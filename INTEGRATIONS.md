# Integrations

Products and services that read or write Mica Markdown files. The tools in
this repository are listed in [IMPLEMENTATIONS.md](IMPLEMENTATIONS.md).

| Integration | What it does |
|---|---|
| Hosted Mica (micadocs.com) | The hosted service. It opens a folder from your storage and reads and writes Mica Markdown files there. It does not yet show threads another tool wrote. Its code is not in this repository, and it has published no conformance report. |

## Planned

Not integrations yet. What exists for each is in this repository:

- **Obsidian**: a plugin, in `adapters/obsidian`, built from source with the
  rest of the repository and copied into a vault by hand, as its README
  says. Nothing in this repository submits it to the app's community plugin
  directory.
- **OpenKnowledge**: no adapter. Notes on setting up the MCP server and the
  skill, with a warning about the app's own editor, are in
  `integrations/openknowledge.md`. The command they give for the server
  runs from a checkout of this repository.

To add an integration, open a pull request adding a row. Describe what it
does with Mica Markdown files, in plain words.
