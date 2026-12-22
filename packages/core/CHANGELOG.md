# @micadocs/core

## 0.3.1

### Patch Changes

- 82ec3a6: The READMEs give the npm install line for each package, now that the packages are on the registry. Nothing in the code changes.

## 0.3.0

### Minor Changes

- 3e2f998: The project is now Mica Docs and the format is called Mica Markdown. Packages move to the `@micadocs` scope, the command is `micadocs` (with `micadocs-mcp` and `micadocs-desk`), environment variables start with `MICADOCS_`, the default configuration folder is named `micadocs`, and `AquaMarkError` is `MicaDocsError`. The earlier command names stay installed as aliases. The format itself is unchanged: markers, sidecar layout and the manifest's `aquamark` key are as before, so existing files stay valid.

### Patch Changes

- f3b3466: Each README says the package is not on a registry yet and gives the commands that build, run and pack it from a checkout of the repository.

## 0.2.0

### Minor Changes

- e1a1cc0: New helpers for hosts. `threads.followDocument` brings a sidecar along after a document was already renamed or moved: it finds the sidecar in the old folder by manifest name, or by token, repairs the manifest, or moves the sidecar to the new folder and refuses a key that is already there. `threads.conflictCopies`, `threads.readMergedThreads` and `threads.mergeConflictCopies` find conflict copies of `comments.jsonl`, read their merge (spec 8.3), and append a copy's missing lines byte for byte in merge order without rewriting the file. `threads.withDocument` reads one document from an editor's text. A new `review` module (`@aquamark/core/review`) holds the review actions the command line runs (add a comment, reply, resolve, reopen, suggest, accept and reject, with document and sidecar ordering and rollback) over a store and a `DocumentWriter`, and the helpers `findQuote`, `headingAt` and `clip`.
