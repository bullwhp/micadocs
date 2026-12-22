# Mica Docs

Mica Docs is the open-source home of Mica Markdown, an open format for review
and automation in plain Markdown, and of the tools that read and write it: a
library, a command, an MCP server, an editor extension and a small review app.
People and software agents use them to comment on a document, suggest changes,
resolve threads and declare scheduled updates.

Formerly AquaMark. The format and its syntax are unchanged.

**Status: 0.x, not published.** No package is on a registry yet: the tools
are built from this repository. The format is at version 0.1. What hosted
Mica already writes in it is stable; the rest of its syntax may change in a
0.x minor version. The packages are unstable: their commands, functions and
output may change in any 0.x version.

## The same files, two ways to open them

- **The open tools in this repository** work on a folder on your own computer:
  any folder, including one your cloud drive already syncs. They need no
  server, no database and no account, and they do not depend on a code host.
- **Hosted Mica** is a service that opens that same folder from your storage
  and adds what needs a server, such as sharing and live co-editing:
  <https://micadocs.com>.

**One limit today.** The open tools read what hosted Mica writes. Hosted Mica
does not yet show a comment, reply or decision that another tool wrote into
the same files: they are in the folder, and they show there once that part of
the service ships.

The format is the contract between the two. What travels with the folder,
whichever tool wrote it:

- the documents;
- comments, suggestions, replies and decisions: markers in the text, and
  thread lines in the sidecar beside the document;
- recipes, as text in the document;
- links written as paths.

What does not travel:

- **A recipe's approval.** It is the record of the tool or host that took it,
  kept outside the folder (spec 9.2). Anywhere else the recipe does nothing
  until a person approves it there.
- **A link written with a host's id for a document** (`mica://doc/<id>`). It
  resolves only on that host. The open tools report it as `needs_host`
  (spec 10.1).
- **Trust in a sidecar.** A sidecar written by another tool is untrusted
  input. The open tools check every sidecar before use, whoever wrote it:
  its size, its manifest and each line (spec 7.4, 7.5 and 12). A host may
  ask for more, such as a mark only it can set, and does not show a sidecar
  it does not trust (spec 6.3).

### In a folder your cloud drive syncs

A synced folder works because everything is files. The open tools read and
write the folder through the file system and nothing else. They never call a
storage provider's API and never sign in to anything.

A sync client copies files; it does not merge them. When two people write
the same file at the same moment, before their machines have synced, the
drive keeps its own conflict copy, usually beside the original. What the
tools do about that:

- **Thread files.** Section 8 of the specification says how a tool brings two
  copies of a thread file back together: as the union of their lines by
  `id`, in `ts` order (spec 8.3). The command reads that merge, and its next
  write appends the missing lines to `comments.jsonl`; the review app shows
  a copy's lines and offers to merge them. A copy is found by its name:
  another file in the same folder whose name starts with `comments` and ends
  in `.jsonl`. A drive that names its conflict copies another way is not
  covered. A line with no `id` or no valid time is not carried over, and a
  copy over 2 MiB is left out. The copies themselves are left for you to
  delete. See "Conflict copies" in
  [packages/cli/README.md](packages/cli/README.md#writing).
- **Documents.** A tool reads a document again just before it writes it, and
  refuses if the text changed in the meantime (`stale_document`, spec 8.5).
  That catches a change that has reached your disk, not one still on another
  machine. A conflict copy of a document is one more Markdown file to the
  tools: they do not merge document text, so comparing the two and keeping
  one is yours to do.
- **Claims** are best effort on storage that syncs (spec 8.4).

## The format in one screen

A comment is an invisible pair of HTML comments around the text it is about.
Its thread lives in an append-only JSON Lines file beside the document.

```markdown
The launch moves to <!--mica:c:q7Lw2RtY9pXa-->the second week of May<!--/mica:c:q7Lw2RtY9pXa-->.
```

```text
notes/Launch.md
notes/.mica/k3J9qzPl2Xa1/manifest.json
notes/.mica/k3J9qzPl2Xa1/comments/comments.jsonl
```

```json
{"id":"Hc81KxwQ0pZr","thread":"q7Lw2RtY9pXa","kind":"comment","ts":"2026-05-02T09:14:00Z","actor":{"name":"Ines Okafor"},"body":"Does this still hold?"}
```

A suggestion is the same idea with `s-` and `s+` pairs; accepting it is a pure
text operation. A `mica-recipe` fence declares a scheduled update that runs
only once a person approves its exact text. A renderer that knows nothing of
Mica Markdown shows the document's text and nothing else.

In the files, the format's namespace is `mica`, and the manifest's version key
is still `aquamark`, so files written under the earlier name stay valid.

Read the full specification in [spec/spec.md](spec/spec.md), or the one-page
version for software agents in [spec/ai-spec.md](spec/ai-spec.md).

## Install

Nothing is published to a package registry yet. Until the first release, the
packages are built from a checkout of this repository, with Node 22 or newer
and pnpm:

```sh
pnpm install
pnpm build
```

The command, `micadocs`, from the repository's root:

```sh
node packages/cli/bin/micadocs --version
node packages/cli/bin/micadocs check spec
```

To call it by name from any folder, define a function while your shell is in
the repository's root. The examples below use it:

```sh
MICADOCS_REPO="$PWD"
micadocs() { node "$MICADOCS_REPO/packages/cli/bin/micadocs" "$@"; }
```

The MCP server, `@micadocs/mcp`, speaks MCP over stdio. A host starts it as a
local command and talks to it on its standard input and output. For example, in a host's JSON
configuration, with the full paths of your checkout and of the folder to
serve:

```json
{
  "mcpServers": {
    "micadocs": {
      "command": "node",
      "args": ["/path/to/micadocs/packages/mcp/bin/micadocs-mcp", "--root", "/path/to/notes"]
    }
  }
}
```

The library, `@micadocs/core`, has no runtime dependencies. To use it, or the
command, in another project, pack the two from the repository's root and
install the archives together. The command's archive needs the library's:

```sh
pnpm -r --filter @micadocs/core --filter @micadocs/cli exec pnpm pack --pack-destination /tmp/micadocs-packs
cd path/to/your/project
npm install /tmp/micadocs-packs/micadocs-core-*.tgz /tmp/micadocs-packs/micadocs-cli-*.tgz
./node_modules/.bin/micadocs --version
```

```js
import { markers } from "@micadocs/core";

markers.strip(text); // the document without its markers
```

An installed copy of a command also answers to its earlier name, such as
`aquamark`.

**After the first release.** The packages will be on the npm registry under
the `@micadocs` scope, and installing the command will be one line,
`npm install --global @micadocs/cli`. It does not work today.

## The review app

`@micadocs/desk` is a small web app for editing and reviewing a folder of
documents: write in a live-preview editor, read the document rendered, with
its math and diagrams drawn, comment, suggest changes, decide on them,
resolve threads, check links and look at recipes, all written to plain files
in the format. Run it on your own
computer (Node 22 or newer), from the repository's root after `pnpm build`:

```sh
node packages/desk/bin/micadocs-desk path/to/folder
```

It serves the app on 127.0.0.1 only, through a printed address that works
once. The build also makes a browser build of the app: static files that run
entirely in the browser, with nothing uploaded. The website in [site](site)
carries it. See
[packages/desk](packages/desk) for what the app does, what it touches on disk
and how it is secured.

## An example

In a folder of Markdown files, with `micadocs` defined as under
[Install](#install):

```sh
# Ines asks a question about a sentence. The command prints the thread token.
micadocs comments add Launch.md --quote "the second week of May" \
  --body "Does this still hold?" --actor "Ines Okafor"

# An agent answers on Tomas's behalf, in another process, at another time.
micadocs comments reply Launch.md --thread <token> \
  --body "Yes, the venue confirmed it." --actor "Tomas Reyes" --via "planning-helper"

# Ines resolves the thread, then suggests a change and accepts it.
micadocs comments resolve Launch.md --thread <token> --actor "Ines Okafor"
micadocs suggest add Launch.md --quote "ten teams" --with "twelve teams" --actor "Ines Okafor"
micadocs suggest accept Launch.md --thread <token> --actor "Ines Okafor"

# Validate a whole folder, for example in CI: exit 0 clean, 1 problems, 2 usage.
micadocs check .

# Add the guards that an older or hand-written file lacks; check warns about each.
micadocs repair Notes.md --actor "Ines Okafor"
```

Before an agent answers a comment, it claims it, so that two agents do not
both answer. The comment's id is in `comments list --json`:

```sh
# Prints the claim's id and "holder", or "not_holder" when an earlier claim holds.
micadocs comments claim Launch.md --comment <comment id> \
  --actor "Tomas Reyes" --via "planning-helper"

# Gives the comment back without answering it.
micadocs comments release Launch.md --claim <claim id> \
  --actor "Tomas Reyes" --via "planning-helper"
```

A `mica-recipe` block runs only after a person approves its exact text, and
only through a program you supply:

```sh
micadocs recipes approve Launch.md --actor "Ines Okafor"

# Lists the approved recipes that are due now, and changes nothing.
micadocs recipes due .

# Runs each due recipe with the program, then checks and, if needed, undoes it.
micadocs recipes run . --actor "Ines Okafor" -- ./update-agent
```

Every write needs `--actor`; `--via` names the agent writing for that person.
See [packages/cli/README.md](packages/cli/README.md) for every command and its
JSON output, and [packages/mcp/README.md](packages/mcp/README.md) for the
server.

## What is here

| Path | What it is |
|---|---|
| [spec/spec.md](spec/spec.md) | The specification, version 0.1 |
| [spec/ai-spec.md](spec/ai-spec.md), [llms.txt](llms.txt) | The format on one page, for software agents |
| [packages/core](packages/core) | `@micadocs/core`: the format as pure functions, with no runtime dependencies |
| [packages/cli](packages/cli) | `@micadocs/cli`: the `micadocs` command, and its operations as a library |
| [packages/mcp](packages/mcp) | `@micadocs/mcp`: a local MCP server over stdio |
| [packages/codemirror](packages/codemirror) | `@micadocs/codemirror`: an editor extension that hides markers, highlights marked text and keeps every edit from breaking a pair |
| [packages/render](packages/render) | `@micadocs/render`: a document as sanitized HTML, with math and recipe cards |
| [packages/diagrams](packages/diagrams) | `@micadocs/diagrams`: diagram, chart and wireframe fences drawn as sanitized SVG |
| [packages/editor](packages/editor) | `@micadocs/editor`: the live-preview editor, with tables and review, as editor extensions |
| [packages/desk](packages/desk) | `@micadocs/desk`: the app that edits and reviews a folder, served on your own computer or built as static files |
| [skills/micadocs](skills/micadocs/SKILL.md) | A skill file that teaches an agent to review through the command or the server |
| [evals](evals) | An offline learnability eval: tasks, a scorer and recorded runs |
| [conformance](conformance) | Cases and a runner that test any implementation through a command |
| [site](site) | The project website as static files: a landing page, the specification and the browser build of the review app |
| [adapters](adapters), [integrations](integrations) | A plugin and setup notes for other tools, as listed in [INTEGRATIONS.md](INTEGRATIONS.md) |
| [IMPLEMENTATIONS.md](IMPLEMENTATIONS.md) | Tools that implement the format, with the conformance level each claims |

## What works

- **Markers** (spec 4): parsing, pairing, orphans, guards, and strip, shape,
  accept, reject and remove as pure functions.
- **Placement** (spec 5): comment anchors and suggestions that respect tables,
  code spans, code fences, math, front matter, HTML and component tags (also
  over several lines of a block quote; an unclosed tag is refused) and whole
  tokens, or refuse with a reason, and a guard before a marker that opens
  a line. Markers stay after a line's opening syntax: a heading's `#`, a
  quote's `>`, a list marker or a task box.
- **Threads and sidecars** (spec 6 to 8): folding, every line kind, the
  bounds, sidecar lookup including re-linking by token and the ambiguous case,
  append with read-back, conflict-copy merge, claims in which the earliest
  live claim holds a comment.
- **Recipes** (spec 9): parsing and validation, time zone names checked
  against a pinned list (release 2026f of the IANA Time Zone Database), the
  approval hash, when a recipe is due, what a run may do, and removal for
  print and export. `recipes run` runs each due recipe with a program you
  supply, then checks the tree root against the limits of spec 9.3 and undoes
  a run that broke one. Approvals, run records and locks are kept under the
  user's config directory, never in the tree.
- **Links** (spec 10): every form, resolution inside a tree, heading and code
  block fragments. A relative link to any file under the root resolves by
  name, Markdown or not; `check` never reads a file that is not Markdown to
  resolve one, and checks fragments only on Markdown documents. Host id links
  report `needs_host`.
- **Rendering profile** (spec 11): fences, callouts, footnotes, checkbox cells,
  math, the chart policy and table-break mending, as validation only.
- **The command-line tool**: every command in its README, including
  conversion to and from CriticMarkup (`{++ ++}`, `{-- --}`,
  `{~~ ~> ~~}`, `{>> <<}`, `{== ==}`) with a documented list of what each
  direction loses.
- **The MCP server**: the same operations as tools over stdio, plus the agent
  spec as a resource and a prompt.
- **Conformance**: the reference implementation passes every case, with no
  expected failures; see [the report](conformance/reports/micadocs-js.md).
- **Independence**: CI installs only the packed packages in a clean container
  with no network, runs a full review through them, and checks that they hold
  no host-specific code.

## What does not work yet

- **Claims are experimental** (spec 8.4). On storage that syncs between
  machines they are best effort: two agents on two machines can each read
  back only their own claim, and both answer.
- **Nothing starts the runner.** It decides what is due when it is started,
  so something must start it. Call it from the operating system's scheduler,
  for example with a crontab line that checks every 15 minutes, here with
  the checkout at `$HOME/micadocs`:
  `*/15 * * * * cd $HOME/notes && node $HOME/micadocs/packages/cli/bin/micadocs recipes run . --actor "Ines Okafor" -- $HOME/bin/update-agent`.
  See [packages/cli/README.md](packages/cli/README.md#running-recipes).

## Known limitations

- **The recipe runner is not a sandbox.** It verifies and reverts inside the
  tree root only: it cannot see what the program does outside the root, such
  as other folders, the network or other processes. Give the program only the
  access you would give it without the runner.
- **A runtime's own time zone data may lag the pinned list.** A recipe whose
  zone is on the list but that the runtime cannot compute stays valid; a run
  of it is skipped with `zone_unsupported` (spec 9.3).
- **A marker at the start of a line needs a guard.** In the base syntax an
  HTML comment that opens a line starts an HTML block, so a renderer that does
  not know Mica Markdown shows that line's emphasis, links and code spans as
  literal characters and splits the paragraph around it. The tools write a
  guard, `&#8288;`, before such a marker (spec 4.6), and the line renders as
  usual. Files written before the guard, or by hand, may lack it: `check`
  reports each such marker as an `unguarded_marker` warning, and
  `micadocs repair <doc>` adds the missing guards. The guard renders as
  nothing but is still a character, so text copied from the rendered page
  holds it. A marker alone on its line inside a paragraph gets no guard, and
  still splits that paragraph in such a renderer.
- **Formatters can make the split permanent.** The Markdown formatters
  tested keep every marker byte for byte, but each of them adds a blank
  line next to a line that an unguarded marker opens, so the paragraph
  stays split after the suggestion is accepted or rejected. They add none
  next to a guarded marker.
- **Some editors damage markers.** Of the rich-text editors tested, one
  escapes every marker when it saves (`&#60;!--mica:...`) and another drops
  them all when it loads, leaving a pending replacement's old and new text
  run together. Neither is reported as an error. Try an editor on a copy
  before using it on documents under review.
- **Renderers that do not pass raw HTML through** either show every marker
  as text or, if they leave raw HTML out, drop the text of a line a marker
  opens.
- **A suggestion that changes a line's opening syntax shows wrongly while
  pending.** A suggestion that keeps a line's syntax, such as `# Launch week`
  to `# Launch day`, suggests only the text after the `#`. One that changes
  the syntax itself, such as a heading's level, a list marker, or adding or
  removing a whole block, is written as given, with its markers before the
  syntax (spec 5, rule 11). Until it is accepted or rejected, a renderer that
  does not know Mica Markdown shows that line as other text: `# Launch week` to
  `## Launch week` shows as one paragraph, `# Launch week## Launch week`.
  Accepting or rejecting it gives the right heading.
- **Markdown only.** Markers are HTML comments, which files whose names end
  in `.mdx` do not accept. The tools refuse to write markers into such a
  file, and `check` reports any marker found in one. Links to such a file
  still resolve.
- **Indented code blocks are not recognised.** Placement keeps markers out
  of fenced code blocks, but not out of a block of lines indented by four
  spaces, where a marker shows as literal text. Use a fenced code block in
  documents under review.
- **Text that looks like the start of a tag is treated as one.** At the end
  of a paragraph, text such as `if a<b then` reads as the start of a tag that
  never closes, and the tools refuse to place a marker in it
  (`inside_tag`). Select text before the `<` instead.

## Development

To work on the tools (Node 22 or newer, pnpm):

```sh
pnpm install
pnpm build
pnpm lint && pnpm typecheck && pnpm test
pnpm conformance
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
