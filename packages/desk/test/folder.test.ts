// SPDX-License-Identifier: MIT
/** What the editor's host answers from the folder: links between documents, images, and paths. */
import { links, type LinkRef } from "@micadocs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DocImages, MAX_IMAGES } from "../src/app/doc-images.js";
import { FolderLinks } from "../src/app/folder-links.js";
import { dirOf, documentAddress, folderPath } from "../src/app/paths.js";
import { documentPaths, documentTree, readFolder } from "../src/app/tree.js";
import { decodeText } from "../src/storage/file-store.js";
import { handleStorage } from "../src/storage/handle.js";
import { fakeRoot, seedFake } from "./fake-handles.js";

/** Long enough for a read through the fake storage, which hashes what it reads. */
const settle = () => new Promise((r) => setTimeout(r, 40));

async function folder(files: Record<string, string | Uint8Array>) {
  const root = fakeRoot();
  for (const [path, data] of Object.entries(files)) await seedFake(root, path, data);
  return handleStorage(root);
}

/** The one link in a line of Markdown. */
function link(markdown: string): LinkRef {
  const found = links.findLinks(markdown);
  expect(found.length).toBe(1);
  return found[0] as LinkRef;
}

describe("paths", () => {
  it("resolves a destination against the document's folder, inside the root only", () => {
    expect(folderPath("a/b/Doc.md", "../c.md")).toBe("a/c.md");
    expect(folderPath("a/Doc.md", "/top.md#x")).toBe("top.md");
    expect(folderPath("Doc.md", "My%20Notes.md")).toBe("My Notes.md");
    expect(folderPath("Doc.md", "../../x.md")).toBeNull();
    expect(folderPath("Doc.md", "https://example.com/x.png")).toBeNull();
    expect(folderPath("Doc.md", "//host/x")).toBeNull();
    expect(folderPath("Doc.md", "data:image/png;base64,AA==")).toBeNull();
    expect(folderPath("Doc.md", "%E0%A4%A")).toBeNull();
    expect(dirOf("a/b/Doc.md")).toBe("a/b");
    expect(dirOf("Doc.md")).toBe("");
  });

  it("writes a document's address so that a link to it resolves from anywhere in the folder", async () => {
    expect(documentAddress("notes/Launch plan (v2).md")).toBe("/notes/Launch%20plan%20%28v2%29.md");
    const storage = await folder({ "notes/Launch plan (v2).md": "# Goals\n", "deep/er/Other.md": "x" });
    const answers = new FolderLinks(async () => null, () => {});
    answers.setTree((await readFolder(storage)).links);
    const written = link(`[plan](${documentAddress("notes/Launch plan (v2).md")}#goals)`);
    expect(answers.resolve("deep/er/Other.md", written)).toMatchObject({ status: "resolved", docId: "notes/Launch plan (v2).md" });
  });
});

describe("the folder, read once", () => {
  it("lists documents for the tree and every file for links, without hidden folders", async () => {
    const storage = await folder({
      "Readme.md": "x",
      "notes/Launch.md": "x",
      "notes/img/chart.png": new Uint8Array([1]),
      "notes/.mica/k/manifest.json": "{}",
      ".git/config.md": "x",
      "node_modules/pkg/README.md": "x",
      "empty/data.csv": "a,b",
    });
    const listing = await readFolder(storage);
    expect(documentPaths(listing.tree)).toEqual(["notes/Launch.md", "Readme.md"]);
    expect(documentPaths(await documentTree(storage))).toEqual(["notes/Launch.md", "Readme.md"]);
    expect(listing.links.docs.map((d) => d.id).sort()).toEqual(["Readme.md", "notes/Launch.md"]);
    expect((listing.links.files ?? []).map((f) => f.id).sort()).toEqual(["empty/data.csv", "notes/img/chart.png"]);
    expect(listing.links.folders.map((f) => f.id).sort()).toEqual(["empty", "notes", "notes/img"]);
  });
});

describe("links between documents", () => {
  async function answers(files: Record<string, string>) {
    const storage = await folder(files);
    const read = vi.fn(async (path: string) => {
      const data = await storage.read(path);
      return data ? decodeText(data.bytes) : null;
    });
    const changed = vi.fn();
    const folderLinks = new FolderLinks(read, changed);
    folderLinks.setTree((await readFolder(storage)).links);
    return { folderLinks, read, changed };
  }

  const FILES = {
    "Readme.md": "# Readme\n",
    "notes/Launch.md": "# Launch\n\n## Budget and dates\n",
    "notes/Budget.md": "# Budget\n",
    "plans/Budget.md": "# Other budget\n",
    "notes/data.csv": "a,b\n",
  };

  it("answers relative path links by the format's rules", async () => {
    const { folderLinks } = await answers(FILES);
    expect(folderLinks.resolve("Readme.md", link("[x](notes/Launch.md)"))).toEqual({ status: "resolved", docId: "notes/Launch.md", fragment: null });
    expect(folderLinks.resolve("notes/Launch.md", link("[x](../Readme.md)"))).toMatchObject({ status: "resolved", docId: "Readme.md" });
    expect(folderLinks.resolve("notes/Launch.md", link("[x](Gone.md)"))).toEqual({ status: "broken" });
    expect(folderLinks.resolve("Readme.md", link("[x](../outside.md)"))).toEqual({ status: "outside" });
    expect(folderLinks.resolve("notes/Launch.md", link("[x](data.csv)"))).toMatchObject({ status: "resolved", docId: "notes/data.csv" });
  });

  it("answers wiki links by name, and says when a name is ambiguous", async () => {
    const { folderLinks } = await answers(FILES);
    expect(folderLinks.resolve("Readme.md", link("[[Launch]]"))).toMatchObject({ status: "resolved", docId: "notes/Launch.md" });
    expect(folderLinks.resolve("Readme.md", link("[[Budget]]"))).toEqual({ status: "ambiguous" });
    expect(folderLinks.resolve("Readme.md", link("[[plans/Budget]]"))).toMatchObject({ status: "resolved", docId: "plans/Budget.md" });
    expect(folderLinks.resolve("Readme.md", link("[[Nothing]]"))).toEqual({ status: "broken" });
  });

  it("has no answer for a link that is not between documents", async () => {
    const { folderLinks } = await answers(FILES);
    expect(folderLinks.resolve("Readme.md", link("[x](https://example.com)"))).toBeNull();
    expect(folderLinks.resolve("Readme.md", link("[x](#here)"))).toBeNull();
    expect(folderLinks.resolve("Readme.md", link("[x](mica://doc/abc)"))).toBeNull();
  });

  it("checks a section once the target's text is read, reading each target once", async () => {
    const { folderLinks, read, changed } = await answers(FILES);
    const good = link("[x](notes/Launch.md#budget-and-dates)");
    const bad = link("[x](notes/Launch.md#nowhere)");
    // Before the text is here the link counts as resolved.
    expect(folderLinks.resolve("Readme.md", bad)).toMatchObject({ status: "resolved", docId: "notes/Launch.md" });
    expect(folderLinks.resolve("Readme.md", good)).toMatchObject({ status: "resolved" });
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(folderLinks.resolve("Readme.md", bad)).toEqual({ status: "section_unknown", docId: "notes/Launch.md", fragment: null });
    expect(folderLinks.resolve("Readme.md", good)).toEqual({ status: "resolved", docId: "notes/Launch.md", fragment: "budget-and-dates" });
    expect(folderLinks.resolve("Readme.md", link("[[Launch#Budget and dates]]"))).toMatchObject({ status: "resolved", fragment: "budget-and-dates" });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("uses the open document's text as it is in the editor, and forgets texts when asked", async () => {
    const { folderLinks, read } = await answers(FILES);
    folderLinks.setText("notes/Launch.md", "# Launch\n\n## Unsaved heading\n");
    expect(folderLinks.resolve("Readme.md", link("[x](notes/Launch.md#unsaved-heading)"))).toMatchObject({ status: "resolved", fragment: "unsaved-heading" });
    expect(read).not.toHaveBeenCalled();
    folderLinks.forget();
    folderLinks.resolve("Readme.md", link("[x](notes/Launch.md#unsaved-heading)"));
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
    expect(folderLinks.resolve("Readme.md", link("[x](notes/Launch.md#unsaved-heading)"))).toMatchObject({ status: "section_unknown" });
  });

  it("keeps a link resolved, and does not ask again, when the target cannot be read", async () => {
    const changed = vi.fn();
    const read = vi.fn(async () => {
      throw new Error("unreadable");
    });
    const folderLinks = new FolderLinks(read, changed);
    folderLinks.setTree({ root: "", folders: [], docs: [{ id: "A.md", name: "A.md", folder: "" }], files: [] });
    for (let i = 0; i < 3; i++) expect(folderLinks.resolve("B.md", link("[x](A.md#part)"))).toMatchObject({ status: "resolved" });
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
  });
});

describe("a document's images", () => {
  const made: string[] = [];
  const revoked: string[] = [];
  const realCreate = URL.createObjectURL;
  const realRevoke = URL.revokeObjectURL;

  function stubUrls(): void {
    made.length = 0;
    revoked.length = 0;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      const url = `blob:test/${made.length}#${blob.type}`;
      made.push(url);
      return url;
    });
    URL.revokeObjectURL = vi.fn((url: string) => void revoked.push(url));
  }

  afterEach(() => {
    URL.createObjectURL = realCreate;
    URL.revokeObjectURL = realRevoke;
  });

  it("reads an image of the folder through storage and answers with an object URL of its type", async () => {
    stubUrls();
    const storage = await folder({ "notes/img/a.png": new Uint8Array([1, 2, 3]), "notes/Doc.md": "x" });
    const read = vi.spyOn(storage, "read");
    const changed = vi.fn();
    const images = new DocImages(storage, changed);
    images.open("notes/Doc.md");
    expect(images.lookup("img/a.png")).toBeNull();
    expect(images.lookup("img/a.png")).toBeNull();
    await settle();
    expect(read.mock.calls.map((c) => c[0])).toEqual(["notes/img/a.png"]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(images.lookup("img/a.png")).toBe("blob:test/0#image/png");
    expect(images.lookup("./img/a.png")).toBe("blob:test/0#image/png");
    expect(images.lookup("/notes/img/a.png")).toBe("blob:test/0#image/png");
  });

  it("answers only for an image type the file policy names, inside the folder", async () => {
    stubUrls();
    const storage = await folder({ "Doc.md": "x", "page.html": "<script>1</script>", "notes.txt": "x", "pic.svg": "<svg/>", ".hidden/x.png": new Uint8Array([1]) });
    const read = vi.spyOn(storage, "read");
    const images = new DocImages(storage, () => {});
    images.open("Doc.md");
    for (const src of ["page.html", "notes.txt", "Doc.md", "https://example.com/a.png", "//example.com/a.png", "data:image/png;base64,AA==", "blob:other", "../up.png", "missing", ""]) {
      expect(images.lookup(src), src).toBeNull();
    }
    await settle();
    expect(read).not.toHaveBeenCalled();
    // A hidden folder is refused by the storage itself; an image that is not there has no answer.
    images.lookup(".hidden/x.png");
    images.lookup("gone.png");
    images.lookup("pic.svg");
    await settle();
    expect(images.lookup(".hidden/x.png")).toBeNull();
    expect(images.lookup("gone.png")).toBeNull();
    expect(images.lookup("pic.svg")).toBe("blob:test/0#image/svg+xml");
    expect(made.length).toBe(1);
  });

  it("revokes every URL when the document closes or another opens, and drops a read that is still under way", async () => {
    stubUrls();
    const storage = await folder({ "Doc.md": "x", "Other.md": "x", "a.png": new Uint8Array([1]), "b.png": new Uint8Array([2]) });
    const images = new DocImages(storage, () => {});
    images.open("Doc.md");
    images.lookup("a.png");
    await settle();
    expect(made.length).toBe(1);
    images.lookup("b.png");
    images.open("Other.md");
    await settle();
    expect(revoked).toEqual(made.slice(0, 1));
    expect(made.length).toBe(1);
    images.lookup("a.png");
    await settle();
    images.close();
    expect(revoked).toEqual(made);
    expect(images.lookup("a.png")).toBeNull();
  });

  it("shows at most a fixed number of images for one document", async () => {
    stubUrls();
    const storage = await folder({ "Doc.md": "x" });
    const read = vi.spyOn(storage, "read");
    const images = new DocImages(storage, () => {});
    images.open("Doc.md");
    for (let i = 0; i < MAX_IMAGES + 20; i++) images.lookup(`img-${i}.png`);
    await settle();
    expect(read).toHaveBeenCalledTimes(MAX_IMAGES);
  });
});
