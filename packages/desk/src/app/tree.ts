// SPDX-License-Identifier: MIT
/**
 * The folder, read once for two uses. The file tree lists its Markdown
 * documents; a folder with no document anywhere inside is left out. The
 * link tree is what `@micadocs/core` resolves links against: every folder,
 * every document and, by name only, every other file.
 *
 * Folders whose names start with a dot are skipped, `.mica` included, and
 * so is `node_modules`.
 */
import type { Tree } from "@micadocs/core";
import { isHiddenName, isMarkdownName } from "../shared/policy.js";
import type { Storage } from "../storage/types.js";

export interface DocNode {
  kind: "doc";
  name: string;
  path: string;
}

export interface FolderNode {
  kind: "folder";
  name: string;
  path: string;
  children: TreeNode[];
}

export type TreeNode = DocNode | FolderNode;

/** What one walk of the folder gives. */
export interface FolderListing {
  /** The documents, for the file tree. */
  tree: FolderNode;
  /** Folders, documents and other files, with ids equal to their paths, for resolving links. */
  links: Tree;
}

/** Most folders walked, so a huge folder cannot hang the app. */
export const MAX_FOLDERS = 2000;

function skipFolder(name: string): boolean {
  return name.startsWith(".") || isHiddenName(name) || name === "node_modules";
}

export async function readFolder(storage: Storage): Promise<FolderListing> {
  const links: Required<Tree> = { root: "", folders: [], docs: [], files: [] };
  let folders = 0;
  async function walk(path: string, name: string): Promise<FolderNode> {
    folders++;
    const entries = (await storage.list(path)) ?? [];
    const children: TreeNode[] = [];
    for (const e of entries) {
      const child = path === "" ? e.name : `${path}/${e.name}`;
      if (e.kind === "folder") {
        if (skipFolder(e.name) || folders >= MAX_FOLDERS) continue;
        links.folders.push({ id: child, name: e.name, parent: path });
        const sub = await walk(child, e.name);
        if (sub.children.length > 0) children.push(sub);
      } else if (e.name.startsWith(".")) {
        continue;
      } else if (isMarkdownName(e.name)) {
        children.push({ kind: "doc", name: e.name, path: child });
        links.docs.push({ id: child, name: e.name, folder: path });
      } else {
        links.files.push({ id: child, name: e.name, folder: path });
      }
    }
    children.sort((a, b) => (a.kind !== b.kind ? (a.kind === "folder" ? -1 : 1) : a.name.localeCompare(b.name)));
    return { kind: "folder", name, path, children };
  }
  return { tree: await walk("", ""), links };
}

/** The folder's Markdown documents as a tree. */
export async function documentTree(storage: Storage): Promise<FolderNode> {
  return (await readFolder(storage)).tree;
}

/** Every document path in a tree, in display order. */
export function documentPaths(node: FolderNode): string[] {
  const out: string[] = [];
  for (const c of node.children) {
    if (c.kind === "doc") out.push(c.path);
    else out.push(...documentPaths(c));
  }
  return out;
}
