# @micadocs/cli

## 0.3.1

### Patch Changes

- 82ec3a6: The READMEs give the npm install line for each package, now that the packages are on the registry. Nothing in the code changes.
- Updated dependencies [82ec3a6]
  - @micadocs/core@0.3.1

## 0.3.0

### Minor Changes

- 3e2f998: The project is now Mica Docs and the format is called Mica Markdown. Packages move to the `@micadocs` scope, the command is `micadocs` (with `micadocs-mcp` and `micadocs-desk`), environment variables start with `MICADOCS_`, the default configuration folder is named `micadocs`, and `AquaMarkError` is `MicaDocsError`. The earlier command names stay installed as aliases. The format itself is unchanged: markers, sidecar layout and the manifest's `aquamark` key are as before, so existing files stay valid.

### Patch Changes

- f3b3466: Each README says the package is not on a registry yet and gives the commands that build, run and pack it from a checkout of the repository.
- Updated dependencies [f3b3466]
- Updated dependencies [3e2f998]
  - @micadocs/core@0.3.0

## 0.2.0

### Minor Changes

- e37ff9d: Merge conflict copies of `comments.jsonl` (spec 8.3). A sync tool may leave copies such as `comments (copy 2).jsonl` beside it. `comments list` and `convert --to criticmarkup` now show the threads of the merge, writing nothing. Every command that writes to the sidecar first appends to `comments.jsonl`, byte for byte and in merge order, each line of a copy whose `id` it does not hold, then its own lines. Existing lines never move, copies are left in place, and lines without an `id` or a valid `ts` are not carried over.

### Patch Changes

- e1a1cc0: The review operations now run the shared sequence in `@aquamark/core`'s `review` module. Output, files written and errors are unchanged.
- Updated dependencies [e1a1cc0]
  - @aquamark/core@0.2.0
