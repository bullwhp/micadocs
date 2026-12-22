// SPDX-License-Identifier: MIT
/**
 * The open document's images. An image is shown only when its destination
 * is a path inside the folder to a file of an image type the file policy
 * names (`imageType`). Its bytes are read through the app's storage, which
 * checks the path and the size, and shown from an object URL the page made
 * itself. Nothing is ever loaded from an address a document names.
 *
 * `lookup` is what the editor and the renderer ask. The first question about
 * an image starts reading it and is answered "not yet"; `changed` is called
 * when it is here. Every URL is revoked when the document closes.
 */
import { imageType } from "../shared/policy.js";
import type { Storage } from "../storage/types.js";
import { folderPath } from "./paths.js";

/** Most images shown for one document. Past it, an image is its alt text. */
export const MAX_IMAGES = 200;

export class DocImages {
  private path: string | null = null;
  /** By tree path: the object URL, or null while it is read and when there is none. */
  private urls = new Map<string, string | null>();
  /** Raised each time a document opens or closes, so a read that is under way is dropped. */
  private generation = 0;

  constructor(
    private readonly storage: Pick<Storage, "read">,
    private readonly changed: () => void,
  ) {}

  /** Show images for the document at `path`, and free those of the document before it. */
  open(path: string): void {
    this.close();
    this.path = path;
  }

  /** Revoke every URL made for the open document. */
  close(): void {
    this.generation++;
    for (const url of this.urls.values()) if (url !== null) URL.revokeObjectURL(url);
    this.urls.clear();
    this.path = null;
  }

  /** Where the image written as `src` loads from, or null: not an image of the folder, not read yet, or not there. */
  readonly lookup = (src: string): string | null => {
    if (this.path === null) return null;
    const path = folderPath(this.path, src);
    const type = path === null ? null : imageType(path);
    if (path === null || type === null) return null;
    const known = this.urls.get(path);
    if (known !== undefined) return known;
    if (this.urls.size >= MAX_IMAGES) return null;
    this.urls.set(path, null);
    void this.load(path, type);
    return null;
  };

  private async load(path: string, type: string): Promise<void> {
    const generation = this.generation;
    const data = await this.storage.read(path).catch(() => null);
    if (generation !== this.generation || !data) return;
    this.urls.set(path, URL.createObjectURL(new Blob([data.bytes as Uint8Array<ArrayBuffer>], { type })));
    this.changed();
  }
}
