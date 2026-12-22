// SPDX-License-Identifier: MIT
/**
 * Answers for a document's links to other documents of the folder: relative
 * path links (`[x](../a/b.md)`) and wiki links (`[[Name]]`), with their
 * sections. The rules are `@micadocs/core`'s (`links.resolveLink`), asked
 * against the folder as the app last read it.
 *
 * A link's section is checked against the target's text. That text is read
 * the first time a link names a section of it: until then the link counts as
 * resolved, and `changed` is called once the text is here, so that whoever
 * drew the link can draw it again.
 */
import { links, type LinkRef, type LinkResolution, type Tree, type TreeDoc } from "@micadocs/core";
import { dirOf } from "./paths.js";

const EMPTY: Tree = { root: "", folders: [], docs: [], files: [] };

export class FolderLinks {
  private tree: Tree = EMPTY;
  private docs = new Map<string, TreeDoc>();
  /** The documents whose text was asked for since the last reset. Each is read once. */
  private asked = new Set<string>();
  /** Raised when the tree is replaced or texts are forgotten, so a read that is under way is dropped. */
  private generation = 0;

  /**
   * @param read A document's text, or null when it cannot be read.
   * @param changed Called when an answer may have changed.
   */
  constructor(
    private readonly read: (path: string) => Promise<string | null>,
    private readonly changed: () => void,
  ) {}

  /** Take a newly read folder. Every text read so far is forgotten. */
  setTree(tree: Tree): void {
    this.generation++;
    this.asked.clear();
    this.tree = { root: tree.root, folders: tree.folders, docs: tree.docs.map((d) => ({ id: d.id, name: d.name, folder: d.folder })), files: tree.files ?? [] };
    this.docs = new Map(this.tree.docs.map((d) => [d.id, d]));
  }

  /** Forget the documents' texts: one was saved, or changed on disk. They are read again when a link asks. */
  forget(): void {
    this.generation++;
    this.asked.clear();
    for (const doc of this.docs.values()) delete doc.content;
  }

  /** Use `text` for the document at `path`: the open document, as it is in the editor. */
  setText(path: string, text: string): void {
    const doc = this.docs.get(path);
    if (doc) doc.content = text;
  }

  /** True when the folder holds a Markdown document at `path`. */
  hasDocument(path: string): boolean {
    return this.docs.has(path);
  }

  /** The answer for one link written in the document at `from`, or null for a link that is not between documents. */
  resolve(from: string, link: LinkRef): LinkResolution | null {
    if (link.kind !== "path" && link.kind !== "wiki") return null;
    const answer = links.resolveLink(link, { tree: this.tree, sourceFolder: dirOf(from) });
    if (answer.status === "resolved" && answer.fragment && answer.docId !== undefined) {
      const target = this.docs.get(answer.docId);
      if (target && target.content === undefined) this.fetch(target);
    }
    return answer;
  }

  /** The lookup an editor or a renderer is given for the document at `from`. */
  lookup(from: string): (link: LinkRef) => LinkResolution | null {
    return (link) => this.resolve(from, link);
  }

  private fetch(doc: TreeDoc): void {
    if (this.asked.has(doc.id)) return;
    this.asked.add(doc.id);
    const generation = this.generation;
    void this.read(doc.id)
      .catch(() => null)
      .then((text) => {
        // A document that cannot be read keeps its links resolved, with their sections unchecked.
        if (generation !== this.generation || text === null) return;
        doc.content = text;
        this.changed();
      });
  }
}
