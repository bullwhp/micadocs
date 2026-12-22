# Implementations

Tools that read or write Mica Markdown files, with the level they claim under spec
section 13 and a link to their published conformance report.

| Implementation | Language | Claimed level | Report |
|---|---|---|---|
| `@micadocs/core` (this repository), with `@micadocs/cli` and `@micadocs/mcp` built on it | TypeScript | Writer | [conformance/reports/micadocs-js.md](conformance/reports/micadocs-js.md) |

The suite drives `@micadocs/core` through its adapter. It passes every case,
866 of them, with no expected failures, so it claims Writer. The command and
the MCP server are built on that library; the suite does not run them, and
each has its own tests. The command reviews end to end and runs recipes, and the
suite's recipe cases pass, but the suite has no end-to-end Reviewer cases,
and Runner builds on Reviewer, so neither level is claimed. None of the three
packages is on a package registry yet: the report is of the code in this
repository.

Hosted Mica is listed in [INTEGRATIONS.md](INTEGRATIONS.md), not here: it has
published no conformance report.

To add an implementation, run the conformance suite against it with
`--strict`, publish the report, and open a pull request adding a row.
