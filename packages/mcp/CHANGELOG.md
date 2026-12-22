# @micadocs/mcp

## 0.3.1

### Patch Changes

- 82ec3a6: The READMEs give the npm install line for each package, now that the packages are on the registry. Nothing in the code changes.
- Updated dependencies [82ec3a6]
  - @micadocs/core@0.3.1
  - @micadocs/cli@0.3.1

## 0.3.0

### Minor Changes

- 3e2f998: The project is now Mica Docs and the format is called Mica Markdown. Packages move to the `@micadocs` scope, the command is `micadocs` (with `micadocs-mcp` and `micadocs-desk`), environment variables start with `MICADOCS_`, the default configuration folder is named `micadocs`, and `AquaMarkError` is `MicaDocsError`. The earlier command names stay installed as aliases. The format itself is unchanged: markers, sidecar layout and the manifest's `aquamark` key are as before, so existing files stay valid.

### Patch Changes

- 3528722: The one-page agent spec the server carries now says that the manifest's `aquamark` key keeps the format's earlier name and is written exactly so. The README names the escape the server writes for `<` in its results.
- f3b3466: Each README says the package is not on a registry yet and gives the commands that build, run and pack it from a checkout of the repository.
- Updated dependencies [f3b3466]
- Updated dependencies [3e2f998]
  - @micadocs/core@0.3.0
  - @micadocs/cli@0.3.0

## 0.2.0

### Patch Changes

- Updated dependencies [e37ff9d]
- Updated dependencies [e1a1cc0]
- Updated dependencies [e1a1cc0]
  - @aquamark/cli@0.2.0
  - @aquamark/core@0.2.0
