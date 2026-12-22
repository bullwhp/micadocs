# @micadocs/core

The Mica Markdown format as a library: markers, placement, threads and sidecars,
recipes, links and the rendering profile, as pure functions over text plus a
small storage interface. No runtime dependencies, no network access.

It implements the Writer level of [Mica Markdown 0.1](../../spec/spec.md). The
[`micadocs` command](../cli) and the [MCP server](../mcp) are built on it.

Status: 0.x, unstable, and not on a package registry yet. Node 22 or newer.

## Install

Until the first release, build it from a checkout of this repository, from
the repository's root:

```sh
pnpm install
pnpm build
```

Inside the repository, a package depends on it as a workspace package
(`"@micadocs/core": "workspace:*"`). For another project, pack it and install
the archive:

```sh
pnpm -r --filter @micadocs/core exec pnpm pack --pack-destination /tmp/micadocs-packs
cd path/to/your/project
npm install /tmp/micadocs-packs/micadocs-core-*.tgz
```

## Use

```js
import { markers, placement } from "@micadocs/core";

const doc = "# Launch\n\nThe launch moves to the second week of May.\n";
const quote = "the second week of May";
const start = doc.indexOf(quote);

const edit = placement.addComment(doc, { start, end: start + quote.length }, markers.mintToken());
// edit.text: "... moves to <!--mica:c:TOKEN-->the second week of May<!--/mica:c:TOKEN-->."

markers.strip(edit.text) === doc; // true
```

## Entry points

| Import | What it holds |
|---|---|
| `@micadocs/core` | The shared types, and every module below as a namespace |
| `@micadocs/core/markers` | Scan, pair, strip, accept, reject and remove markers (spec 4) |
| `@micadocs/core/placement` | Where a marker may go, and adding comments and suggestions (spec 5) |
| `@micadocs/core/threads` | Thread lines, folding, sidecars, following a moved document, and merging conflict copies (spec 6 to 8) |
| `@micadocs/core/review` | Review actions over a store: comment, reply, resolve, reopen, suggest, accept and reject, with the text helpers they use |
| `@micadocs/core/recipes` | Recipe blocks, schedules, the approval hash and run limits (spec 9) |
| `@micadocs/core/links` | Finding and resolving links and fragments (spec 10) |
| `@micadocs/core/render` | The rendering profile and the chart policy, as validation (spec 11) |
| `@micadocs/core/node` | A thread store over the local file system |

Everything except `@micadocs/core/node` runs without file system access.

## For hosts

A tool or an editor that writes review threads can share one sequence, so
every host writes the same bytes for the same input:

- `review.addComment`, `reply`, `resolve`, `reopen`, `addSuggestion`,
  `accept` and `reject` take a `ReviewEnv` (a `FileStore`, and optionally a
  `DocumentWriter`, a clock and a random source), the document's path and
  text, and an actor. Each writes the document first, then appends the
  thread's lines with read-back, and puts the document back if the lines
  cannot be written. `review.storeWriter` writes through the store and
  refuses a stale document (spec 8.5); an editor can supply its own writer,
  which is handed the operation as well as the new text.
- By default, conflict copies beside `comments.jsonl` are merged into it
  first by appending their missing lines (`threads.mergeConflictCopies`), and
  threads are read from the merge (`threads.readMergedThreads`). Set
  `conflictCopies: "ignore"` to read `comments.jsonl` alone.
- `threads.followDocument` brings a sidecar along after the host has already
  renamed or moved a document; `threads.moveDocument` moves both.
- `threads.withDocument` lets the sidecar lookup see an editor's unsaved
  text.
- `review.findQuote`, `headingAt` and `clip` are the helpers that locate a
  quote and fill in an `anchor` line.

```js
import { review, threads } from "@micadocs/core";

const store = threads.memoryStore({ "notes/Plan.md": "# Fair\n\nOpens in April.\n" });
const text = await store.readText("notes/Plan.md");
const range = review.findQuote(text, "April");
const result = await review.addComment({ store }, { path: "notes/Plan.md", text }, { name: "Ana Lindqvist" }, range, "Which week?");
// result.thread is the new token; notes/.mica/<key>/comments/comments.jsonl holds an anchor line and a comment line.
```

## License

MIT
