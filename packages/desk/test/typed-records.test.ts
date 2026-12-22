// SPDX-License-Identifier: MIT
/**
 * The rules the records of typed suggestions keep to, each tried against
 * the order of events that would break it.
 */
import { markers, placement, threads, type FileStore } from "@micadocs/core";
import { describe, expect, it } from "vitest";
import { TypedRecords } from "../src/app/typed-records.js";
import { fileStore } from "../src/storage/file-store.js";
import { handleStorage } from "../src/storage/handle.js";
import { fakeRoot, seedFake } from "./fake-handles.js";

const PLAIN = "# Launch\n\nThe launch moves to the second week of May.\n";
const FIRST = "q7Lw2RtY9pXa";
const SECOND = "k3J9qzPl2Xa1";

/** `text` with a suggested insertion of `word` at its start under `token`, as the format library writes one. */
const suggested = (text: string, token: string, word = "Draft. "): string => placement.addSuggestion(text, { start: 0, end: 0 }, word, token).text;

interface Control {
  /** While true, a line of comments cannot be appended. */
  failAppend: boolean;
  /** While true, no document can be read; while it names a path, that document cannot. */
  failRead: boolean | string;
  /** Awaited before the next line of comments is appended, then cleared. */
  hold: { gate: Promise<void>; started(): void } | null;
  /** Every document read, by path. */
  reads: string[];
}

async function setup(name: string | null = "Ines Okafor") {
  const root = fakeRoot();
  await seedFake(root, "Launch.md", PLAIN);
  await seedFake(root, "Notes.md", PLAIN);
  const inner = fileStore(handleStorage(root));
  const control: Control = { failAppend: false, failRead: false, hold: null, reads: [] };
  const store: FileStore = {
    ...inner,
    async readText(path) {
      if (path.endsWith(".md")) {
        control.reads.push(path);
        if (control.failRead === true || control.failRead === path) throw new Error("the disk does not answer");
      }
      return inner.readText(path);
    },
    async appendText(path, text) {
      if (control.failAppend) throw new Error("the disk is full");
      const held = control.hold;
      if (held) {
        control.hold = null;
        held.started();
        await held.gate;
      }
      return inner.appendText(path, text);
    },
  };
  const person = { name };
  const records = new TypedRecords(store, () => (person.name ? { name: person.name } : null));
  /** The comment lines beside `path`, as `[kind, thread, name]`. */
  const lines = async (path = "Launch.md"): Promise<string[][]> => {
    const found = await threads.findSidecar(inner, path);
    if (found.status !== "found") return [];
    return ((await inner.readText(found.sidecar.commentsPath)) ?? "")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { kind: string; thread: string; actor: { name: string } })
      .map((l) => [l.kind, l.thread, l.actor.name]);
  };
  return { records, control, inner, lines, person };
}

/** A gate a test opens when it is ready, and a promise for the moment something reaches it. */
function gate(): { hold: { gate: Promise<void>; started(): void }; reached: Promise<void>; open(): void } {
  let open = (): void => {};
  let started = (): void => {};
  const reached = new Promise<void>((resolve) => (started = resolve));
  return { hold: { gate: new Promise<void>((resolve) => (open = resolve)), started }, reached, open: () => open() };
}

describe("the records of typed suggestions", () => {
  it("writes a record once the file holds the suggestion, under the person's name, and only once", async () => {
    const { records, inner, lines } = await setup();
    records.note("Launch.md", FIRST);
    await inner.writeText("Launch.md", suggested(PLAIN, FIRST));
    expect(await records.round(true)).toEqual({ wrote: ["Launch.md"], recovered: false });
    expect(await lines()).toEqual([["anchor", FIRST, "Ines Okafor"]]);
    expect(records.waiting()).toBe(false);
    expect(records.failure()).toBeNull();
    await records.round(true);
    await records.round(false);
    expect(await lines()).toEqual([["anchor", FIRST, "Ines Okafor"]]);
  });

  it("never forgets a token for being absent: one that is in no text now is recorded when a later save writes it", async () => {
    const { records, inner, lines } = await setup();
    // Typed, then undone before the save: the file never held it.
    records.note("Launch.md", FIRST);
    expect(await records.round(true)).toEqual({ wrote: [], recovered: false });
    await records.round(false);
    await records.round(true);
    expect(await lines()).toEqual([]);
    expect(records.waiting()).toBe(false);
    // Redone, which mints nothing, and saved.
    await inner.writeText("Launch.md", suggested(PLAIN, FIRST));
    await records.round(true);
    expect(await lines()).toEqual([["anchor", FIRST, "Ines Okafor"]]);
  });

  it("leaves a token typed during a round as it is, whichever document is open by then", async () => {
    const { records, control, inner, lines } = await setup();
    records.note("Launch.md", FIRST);
    await inner.writeText("Launch.md", suggested(PLAIN, FIRST));
    const held = gate();
    control.hold = held.hold;
    const round = records.round(true);
    await held.reached;
    // While the first record is being written, a second suggestion is typed into the same document.
    records.note("Launch.md", SECOND);
    held.open();
    expect((await round).wrote).toEqual(["Launch.md"]);
    expect(await lines()).toEqual([["anchor", FIRST, "Ines Okafor"]]);
    // The round that had not asked about it did not decide it: its save gives it its record.
    await inner.writeText("Launch.md", suggested(suggested(PLAIN, FIRST), SECOND, "Again. "));
    await records.round(true);
    expect(await lines()).toEqual([
      ["anchor", FIRST, "Ines Okafor"],
      ["anchor", SECOND, "Ines Okafor"],
    ]);
  });

  it("counts a failed document as still waiting, says why, and writes its record at a later check", async () => {
    const { records, control, inner, lines } = await setup();
    records.note("Launch.md", FIRST);
    await inner.writeText("Launch.md", suggested(PLAIN, FIRST));
    control.failAppend = true;
    expect(await records.round(true)).toEqual({ wrote: [], recovered: false });
    expect(records.waiting()).toBe(true);
    expect((records.failure()?.reason as Error).message).toBe("the disk is full");
    await records.round(false);
    expect(records.failure()).not.toBeNull();
    expect(await lines()).toEqual([]);
    control.failAppend = false;
    expect(await records.round(false)).toEqual({ wrote: ["Launch.md"], recovered: true });
    expect(records.failure()).toBeNull();
    expect(records.waiting()).toBe(false);
    expect(await lines()).toEqual([["anchor", FIRST, "Ines Okafor"]]);
  });

  it("counts a document that could not be read as failed, since nothing is known of it", async () => {
    const { records, control, inner, lines } = await setup();
    records.note("Launch.md", FIRST);
    await inner.writeText("Launch.md", suggested(PLAIN, FIRST));
    control.failRead = true;
    await records.round(true);
    expect(records.waiting()).toBe(true);
    expect((records.failure()?.reason as Error).message).toBe("the disk does not answer");
    control.failRead = false;
    expect(await records.round(false)).toEqual({ wrote: ["Launch.md"], recovered: true });
    expect(await lines()).toEqual([["anchor", FIRST, "Ines Okafor"]]);
  });

  it("takes a document put off, because two comments folders claim it, for neither written nor failed anew", async () => {
    const { records, control, inner, lines } = await setup();
    const claim = async (key: string, document: string): Promise<void> => {
      await inner.writeText(`.mica/${key}/manifest.json`, JSON.stringify({ aquamark: "0.1", key, document }));
      await inner.writeText(`.mica/${key}/comments/comments.jsonl`, "");
    };
    const written = async (key: string): Promise<string> => (await inner.readText(`.mica/${key}/comments/comments.jsonl`)) ?? "";

    // Put off from the start: it waits, and nothing is said to have failed.
    await claim("first", "Notes.md");
    await claim("second", "Notes.md");
    records.note("Notes.md", SECOND);
    await inner.writeText("Notes.md", suggested(PLAIN, SECOND));
    expect(await records.round(true)).toEqual({ wrote: [], recovered: false });
    expect(records.waiting()).toBe(true);
    expect(records.failure()).toBeNull();

    // A write that had failed and is then put off is still a failure the person was told of.
    records.note("Launch.md", FIRST);
    await inner.writeText("Launch.md", suggested(PLAIN, FIRST));
    control.failAppend = true;
    await records.round(true);
    expect(records.failure()).not.toBeNull();
    control.failAppend = false;
    // The failed round made the document's comments folder. A second one now claims the document too.
    await claim("third", "Launch.md");
    expect((await threads.findSidecar(inner, "Launch.md")).status).toBe("ambiguous_sidecar");
    expect(await records.round(false)).toEqual({ wrote: [], recovered: false });
    expect(records.failure()).not.toBeNull();
    expect(records.waiting()).toBe(true);
    for (const key of ["first", "second", "third"]) expect(await written(key)).toBe("");

    // Each is written once one folder is left claiming its document.
    await claim("second", "Elsewhere.md");
    await claim("third", "Elsewhere.md");
    expect(await records.round(false)).toEqual({ wrote: ["Notes.md", "Launch.md"], recovered: true });
    expect(records.failure()).toBeNull();
    expect(records.waiting()).toBe(false);
    expect(JSON.parse(await written("first"))).toMatchObject({ kind: "anchor", thread: SECOND });
    expect(await written("third")).toBe("");
    expect(await lines("Launch.md")).toEqual([["anchor", FIRST, "Ines Okafor"]]);
  });

  it("stops waiting, and stops saying it failed, when the file no longer holds the suggestion, yet remembers it", async () => {
    const { records, control, inner, lines } = await setup();
    records.note("Launch.md", FIRST);
    await inner.writeText("Launch.md", suggested(PLAIN, FIRST));
    control.failAppend = true;
    await records.round(true);
    expect(records.failure()).not.toBeNull();
    // Another program takes the suggestion out of the file.
    await inner.writeText("Launch.md", PLAIN);
    expect(await records.round(false)).toEqual({ wrote: [], recovered: false });
    expect(records.failure()).toBeNull();
    expect(records.waiting()).toBe(false);
    // If the file ever holds it again, the next save's round still knows whose it is.
    control.failAppend = false;
    await inner.writeText("Launch.md", suggested(PLAIN, FIRST));
    expect(await records.round(true)).toEqual({ wrote: ["Launch.md"], recovered: false });
    expect(await lines()).toEqual([["anchor", FIRST, "Ines Okafor"]]);
  });

  it("reads at a check only the documents with a suggestion waiting, and after a save every remembered one", async () => {
    const { records, control, inner } = await setup();
    records.note("Launch.md", FIRST);
    records.note("Notes.md", SECOND);
    await records.round(false);
    expect(control.reads).toEqual([]);
    await records.round(true);
    expect(control.reads).toEqual(["Launch.md", "Notes.md"]);
    // One of them is saved and its record fails: only that one is read at the checks that follow.
    await inner.writeText("Notes.md", suggested(PLAIN, SECOND));
    control.failAppend = true;
    await records.round(true);
    control.reads.length = 0;
    await records.round(false);
    await records.round(false);
    expect(control.reads).toEqual(["Notes.md", "Notes.md"]);
  });

  it("runs one round at a time, so two that are asked for together write one record", async () => {
    const { records, control, inner, lines } = await setup();
    records.note("Launch.md", FIRST);
    await inner.writeText("Launch.md", suggested(PLAIN, FIRST));
    const held = gate();
    control.hold = held.hold;
    const one = records.round(true);
    const two = records.round(false);
    await held.reached;
    held.open();
    expect(await one).toEqual({ wrote: ["Launch.md"], recovered: false });
    expect(await two).toEqual({ wrote: [], recovered: false });
    expect(await lines()).toEqual([["anchor", FIRST, "Ines Okafor"]]);
  });

  it("finds a record another program wrote and writes no second one", async () => {
    const { records, inner, lines } = await setup();
    records.note("Launch.md", FIRST);
    await inner.writeText("Launch.md", suggested(PLAIN, FIRST));
    const sidecar = await threads.ensureSidecar(inner, "Launch.md");
    const line = threads.createLine({ thread: FIRST, kind: "anchor", quote: "Draft. ", heading: "", shape: "insert", actor: { name: "Tomas Lind" } } as never, new Date());
    await inner.appendText(sidecar.commentsPath, `${threads.serializeLine(line)}\n`);
    expect(await records.round(true)).toEqual({ wrote: ["Launch.md"], recovered: false });
    expect(await lines()).toEqual([["anchor", FIRST, "Tomas Lind"]]);
    expect(records.waiting()).toBe(false);
  });

  it("writes nothing without a name, and keeps what it remembers for when there is one", async () => {
    const { records, inner, lines, person } = await setup(null);
    records.note("Launch.md", FIRST);
    await inner.writeText("Launch.md", suggested(PLAIN, FIRST));
    expect(await records.round(true)).toEqual({ wrote: [], recovered: false });
    expect(await lines()).toEqual([]);
    person.name = "Ines Okafor";
    await records.round(true);
    expect(await lines()).toEqual([["anchor", FIRST, "Ines Okafor"]]);
    expect(markers.shape((await inner.readText("Launch.md")) ?? "", FIRST)).toMatchObject({ kind: "insert" });
  });

  it("gives, as the reason for a failure, the reason of a record that is still unwritten, and names its document", async () => {
    const { records, control, inner } = await setup();
    const message = (): string | undefined => (records.failure()?.reason as Error | undefined)?.message;
    records.note("Launch.md", FIRST);
    records.note("Notes.md", SECOND);
    await inner.writeText("Launch.md", suggested(PLAIN, FIRST));
    await inner.writeText("Notes.md", suggested(PLAIN, SECOND));
    // Each fails for a reason of its own: one document cannot be read, the other's line cannot be appended.
    control.failRead = "Launch.md";
    control.failAppend = true;
    await records.round(true);
    expect(records.failure()).toMatchObject({ path: "Launch.md" });
    expect(message()).toBe("the disk does not answer");

    // The second is then put off, which is no new failure, while the first fails once more and then recovers.
    control.failAppend = false;
    await inner.writeText(".mica/other/manifest.json", JSON.stringify({ aquamark: "0.1", key: "other", document: "Notes.md" }));
    await inner.writeText(".mica/other/comments/comments.jsonl", "");
    await records.round(false);
    expect(records.failure()).toMatchObject({ path: "Launch.md" });
    control.failRead = false;
    expect(await records.round(false)).toEqual({ wrote: ["Launch.md"], recovered: true });
    // What is still unwritten is the second document's record, and the reason given is its own, not the one that recovered.
    expect(records.failure()).toMatchObject({ path: "Notes.md" });
    expect(message()).toBe("the disk is full");

    // A later failure of another document does not replace that reason either.
    records.note("Launch.md", "p0Qw8ErT5yUi");
    await inner.writeText("Launch.md", suggested((await inner.readText("Launch.md")) ?? "", "p0Qw8ErT5yUi", "Again. "));
    control.failRead = "Launch.md";
    await records.round(true);
    expect(records.failure()).toMatchObject({ path: "Notes.md" });
    expect(message()).toBe("the disk is full");
    // Once the second document's record is written, the failure left is the first document's, with its own reason.
    await inner.writeText(".mica/other/manifest.json", JSON.stringify({ aquamark: "0.1", key: "other", document: "Elsewhere.md" }));
    expect(await records.round(false)).toEqual({ wrote: ["Notes.md"], recovered: true });
    expect(records.failure()).toMatchObject({ path: "Launch.md" });
    expect(message()).toBe("the disk does not answer");
    control.failRead = false;
    await records.round(false);
    expect(records.failure()).toBeNull();
  });
});

