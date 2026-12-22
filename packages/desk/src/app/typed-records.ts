// SPDX-License-Identifier: MIT
/**
 * The records of suggestions that were typed into documents.
 *
 * A suggestion typed in suggest mode is markers in the editor's text. Its
 * thread record, an `anchor` line in the comments file under the person's
 * name, can only be written once a save has put those markers in the file.
 * This module remembers each typed token, by the path of its document, and
 * writes the record when the file holds the suggestion.
 *
 * What it keeps to, whatever happens between its steps:
 *
 * - A token is forgotten only when its record is known to exist: written
 *   here, or found in the comments file. It is never forgotten because a
 *   text does not hold it, since an undo, a redo or a save still under way
 *   can bring it back, and it costs nothing to remember.
 * - A token is waiting while the file, as last read, holds its suggestion
 *   and the record is not written. It stops waiting, without being
 *   forgotten, when a later reading of the file no longer holds it.
 * - A round decides from what it read, and touches only the tokens it
 *   began with. A token typed while it was reading or writing is left as it
 *   is, for the round after the save that writes it.
 * - A document whose round failed, or was put off because more than one
 *   comments folder claims it, has every token it asked about still
 *   waiting. A token that has failed stays marked so, with the reason of
 *   its own last failure, until its record is written or its suggestion is
 *   gone from the file.
 * - Rounds run one at a time.
 *
 * After a save every remembered document is read, since a save is how a
 * token reaches a file. At a check only the documents with a token waiting
 * are, so remembering costs no reading.
 */
import { markers, type Actor, type FileStore } from "@micadocs/core";
import { actions } from "./review.js";

/**
 * `typed`: remembered, not known to be in the file. `waiting`: in the file,
 * record not written. `failed`: waiting, and a write has failed, for the
 * reason kept with it: the reason of this token's own last failure.
 */
type TokenState = { kind: "typed" } | { kind: "waiting" } | { kind: "failed"; reason: unknown };

const TYPED: TokenState = { kind: "typed" };
const WAITING: TokenState = { kind: "waiting" };

/** What one round did. */
export interface RoundResult {
  /** The paths of the documents that were given a record. */
  wrote: string[];
  /** True when a record that had failed before was written in this round. */
  recovered: boolean;
}

export class TypedRecords {
  private readonly tokens = new Map<string, Map<string, TokenState>>();
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: FileStore,
    /** The person to write records under, or null while they have given no name. */
    private readonly actor: () => Actor | null,
  ) {}

  /** Remember a suggestion typed into the document at `path`. */
  note(path: string, token: string): void {
    const tokens = this.tokens.get(path) ?? new Map<string, TokenState>();
    if (!tokens.has(token)) tokens.set(token, TYPED);
    this.tokens.set(path, tokens);
  }

  /** True while some document has a suggestion in its file whose record is not written. */
  waiting(): boolean {
    return [...this.tokens.values()].some((tokens) => [...tokens.values()].some((state) => state.kind !== "typed"));
  }

  /**
   * A record that has failed and is still unwritten, or null when there is
   * none: the first such, by the order documents and suggestions were
   * remembered in, with its document's path and the reason of its own last
   * failure. A failure that has recovered, or another document's, is never
   * the one given.
   */
  failure(): { path: string; reason: unknown } | null {
    for (const [path, tokens] of this.tokens) {
      for (const state of tokens.values()) if (state.kind === "failed") return { path, reason: state.reason };
    }
    return null;
  }

  /**
   * Write the records that can be written. `all` reads every remembered
   * document, as after a save; without it only the documents with a token
   * waiting are read. Rounds run one after another, in the order asked.
   */
  round(all: boolean): Promise<RoundResult> {
    const next = this.last.then(() => this.run(all));
    this.last = next.catch(() => {});
    return next;
  }

  private async run(all: boolean): Promise<RoundResult> {
    const result: RoundResult = { wrote: [], recovered: false };
    const actor = this.actor();
    // No record is written without a name. A save asks for the name first, so a round after a save has one.
    if (!actor) return result;
    for (const [path, held] of [...this.tokens]) {
      // Only the tokens this round begins with are decided by it.
      const asked = [...held.keys()].filter((token) => all || held.get(token)?.kind !== "typed");
      if (asked.length === 0) continue;
      let saved: string[] | null = null;
      let recorded: string[] = [];
      let error: unknown = null;
      try {
        const text = await this.store.readText(path);
        saved = text === null ? [] : asked.filter((token) => markers.shape(text, token) !== null);
        if (text !== null && saved.length > 0) recorded = await actions.recordTyped({ store: this.store, doc: { path, text }, actor }, saved);
      } catch (err) {
        error = err;
      }
      // Everything above waited on the disk. What follows is decided in one step, on the tokens as they stand now.
      const now = this.tokens.get(path);
      if (!now) continue;
      const put = (token: string, state: TokenState): void => {
        if (now.has(token)) now.set(token, state);
      };
      if (recorded.length > 0) result.wrote.push(path);
      for (const token of recorded) {
        if (now.get(token)?.kind === "failed") result.recovered = true;
        now.delete(token);
      }
      for (const token of asked) {
        if (!now.has(token)) continue;
        if (saved !== null && !saved.includes(token)) {
          // The file was read and does not hold this suggestion.
          put(token, TYPED);
        } else if (error === null) {
          // In the file, and no record came of it though nothing failed: it waits, to be tried again.
          if (now.get(token)?.kind === "typed") put(token, WAITING);
        } else if ((error as { code?: string } | null)?.code === "ambiguous_sidecar") {
          // Put off until a person keeps one comments folder. Not a failure, and not a success either:
          // a token that had failed keeps that, with the reason it failed for.
          if (now.get(token)?.kind === "typed") put(token, WAITING);
        } else {
          // The write failed, or the file could not even be read to tell.
          put(token, { kind: "failed", reason: error });
        }
      }
      if (now.size === 0) this.tokens.delete(path);
    }
    return result;
  }
}
