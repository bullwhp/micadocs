---
"@micadocs/core": minor
"@micadocs/cli": minor
"@micadocs/mcp": minor
"@micadocs/codemirror": minor
"@micadocs/desk": minor
---

The project is now Mica Docs and the format is called Mica Markdown. Packages move to the `@micadocs` scope, the command is `micadocs` (with `micadocs-mcp` and `micadocs-desk`), environment variables start with `MICADOCS_`, the default configuration folder is named `micadocs`, and `AquaMarkError` is `MicaDocsError`. The earlier command names stay installed as aliases. The format itself is unchanged: markers, sidecar layout and the manifest's `aquamark` key are as before, so existing files stay valid.
