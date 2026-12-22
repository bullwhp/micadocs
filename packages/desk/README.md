# @micadocs/desk

A small web app for editing and reviewing a folder of
[Mica Markdown 0.1](../../spec/spec.md) documents: write them in a
live-preview editor, read them rendered, comment, suggest changes, decide on
suggestions, resolve threads, check the folder and look at its recipes.
Everything it writes is plain files in the folder, in the format the
specification defines, so the command, the MCP server and any other Mica
Markdown tool see the same documents and the same review.

Status: 0.x, unstable.

**What it is not.** It is not a notes app with its own storage. It has no
accounts, does no sharing, syncs nothing and stores nothing in the cloud,
and it has no live co-editing. Hosted Mica (micadocs.com) is a service that
opens the same folder from your storage and adds what needs a server, such
as sharing and live co-editing. The app never runs a recipe.

## Start it

You need Node 22 or newer, and a checkout of this repository. The package is
not on a registry yet, so the app is started from the checkout:

```sh
pnpm install && pnpm build
node packages/desk/bin/micadocs-desk [folder] [--port <n>] [--no-open]
```

After the first release, the one-line form will be
`npx --yes @micadocs/desk [folder]`, with the same options.

- `folder`: the folder to review. Default: the current folder.
- `--port <n>`: listen on this port (1024 to 65535). Default: a free port.
- `--no-open`: print the address but do not open a browser.

The command starts a server on 127.0.0.1, prints an address and opens it in
your browser. The address works once: it carries a secret that the browser
exchanges for a session cookie. Press Ctrl+C to stop.

There is also a build of the app that runs entirely in the browser, with no
server of its own; see [The browser build](#the-browser-build). It is this
same review app as static files, not hosted Mica.

## What you can do

- **Edit.** The folder's Markdown documents are listed on the left, without
  folders whose names start with a dot. The editor is
  [`@micadocs/editor`](../editor)'s live preview: Markdown is styled as it
  will read, and a piece of syntax shows again when the cursor is on it. It
  has undo and redo, the usual keys, search (Ctrl+F) and coloured code in
  fences. The file's own line endings are kept, and a save writes the text
  exactly as it stands.
- **Tables.** A table is drawn as a grid and edited in place: press a cell
  to type in it, Tab to move on, and use the handles around the table, or
  its menu (a context click, or Shift+F10), to add, move, align and delete
  rows and columns. The file keeps the pipe table it had: editing a cell
  changes that cell's text and nothing else, and a typed `|` is written
  `\|`. A tag typed in a cell is text. See
  [`@micadocs/editor`](../editor/README.md#tables) for the keys and for
  the tables that are shown as pipe text instead.
- **Read.** The reading view beside the editor is the same text rendered by
  [`@micadocs/render`](../render), and can be hidden. It shows the document
  as it stands: a suggestion still waiting for a decision is not applied.
- **What is drawn**, in both views: math (`$x^2$`, `$$` blocks and `math`
  fences); `mermaid` diagrams, `vega-lite` charts and `wirelith` wireframes,
  through [`@micadocs/diagrams`](../diagrams); callouts, footnotes, task
  boxes and collapsible sections; and the document's recipe block as a
  card. A block that cannot be drawn stays as its source, with a one-line
  note saying why. See [What is not drawn](#what-is-not-drawn).
- **Links and images.** A link to another document of the folder, written
  as a relative path (`[plan](../plans/Q1.md#goals)`) or as `[[Name]]`, is
  drawn as a chip and opens that document in the app, at the section it
  names. A link the folder cannot answer is marked as broken, ambiguous or
  outside the folder. A web link opens in a new tab. An image is shown when
  it is a file of the folder. The copy-link button on a heading copies an
  address such as `/notes/Launch.md#dates`, which works as a link from any
  document of the folder.
- **Comment and suggest.** Select text and choose Comment (Ctrl+Alt+M, or
  the Comment row of the editor's context menu), or Suggest to propose
  replacing, deleting or inserting text. In the editor a thread's markers
  and guard characters are hidden and its text is highlighted, also inside
  a table cell. A marker shows, dimmed, while the selection touches it. No
  edit can leave half a marker behind: a deletion that cuts into one marker
  of a pair takes its partner too, and the text between them stays.
- **Suggest as you type.** With "Suggest as you type" on, the document is
  not changed by what you type: typed text becomes a suggested insertion,
  deleted text stays and becomes a suggested deletion, and typing over a
  selection is a suggested replacement. The markers are written by the
  format's own placement rules, so a suggestion is refused, with a reason,
  where the format allows none, such as inside a code block. You can go on
  typing inside a suggestion of your own, and not inside someone else's:
  whose it is goes by the name it was started under, which, like every name
  here, is not verified. When the text is saved, each new suggestion gets
  its thread in the comments file, under your name. If that record cannot
  be written, the app says so in a notice that stays, whatever document you
  open, until the record is written, and tries again every few seconds
  while the folder stays open; until then the suggestion is in the document
  with no name beside it. A record that is put off because more than one
  comments folder claims the document is written once one is left.

  A suggestion can change the text inside one table cell, and nothing else
  about a table: the format has no way to write "add this row" as a
  suggestion. So while suggesting, a table's rows and columns cannot be
  added, removed, moved, aligned or resized, and an edit cannot run from
  one cell into another. The table's menu, its handles and bars, Tab in the
  last cell and such an edit change nothing then, and the app says why. Turn the mode off to change the table itself; that is an ordinary
  edit, not a suggestion.
- **Threads.** Each thread shows where it is, its comments with the names
  written in the file, its decision, and who holds a claim on it and until
  when. Reply, resolve and reopen; accept or reject a suggestion. Putting
  the cursor in a thread's text in the document, or pressing it, makes its
  card the current one, so a suggestion is decided from where it stands; a
  thread that is resolved is drawn fainter in the document. A thread
  whose place in the text is gone is still listed. Lines of kinds the app
  does not know stay in the file untouched.
- **Problems.** What the command's `check` reports for the open document or
  the whole folder, including review marks that need a guard character.
- **Recipes.** A document's recipe block, its schedule in words and what a
  run may do. In the local app you can approve it, and see when it is next
  due and how its last run ended, from the same records the command keeps.
- **Your name.** The app asks for it before your first write and remembers
  it. Names are shown exactly as written: anyone can write any name into a
  file, so the app does not treat them as verified.

Only a Markdown document the app is allowed to write opens for editing. Any
other file opens read-only: the editor takes no typing, and nothing is
saved, commented on or suggested.

The app works with the keyboard: every control is a labelled button, link
or field with a visible focus, the side panels are tabs you move between
with the arrow keys, and Ctrl+S saves. Inside the editor Tab indents; press
Escape and then Tab to move on. The app follows the system's light or dark
setting, or the one you choose.

While no document is open, the app shows one link, "Open this folder in
Mica", to <https://micadocs.com>, the hosted service. It is a plain link.
The app asks that site for nothing and adds nothing to the address.

### What is not drawn

- A table inside a list item or a quote, and one that a comment's or a
  suggestion's markers cross from cell to cell, is edited as its pipe text.
  The reading view draws it.
- A chart must hold its data inline. One that names a remote address is
  refused, with a note.
- A diagram that names an address to load is not drawn: a node drawn as a
  picture, a participant's icon, `url(...)` in a class definition, a theme
  value or a style sheet in a directive. The block shows "it names an
  address to load, and a diagram loads nothing" in place of the drawing,
  and nothing is asked for, of another site or of the app's own.
- Every kind of diagram the browser tests try is drawn, and so are icons
  (an architecture diagram, or a flowchart node drawn as an icon) and math
  inside a sequence diagram. A link on a sequence diagram's actor is drawn
  as part of the diagram, but its menu does not open: it works by a click
  handler, and no drawing keeps a handler.
- If the diagram frame cannot start, or its document does not carry the
  frame's policy, diagrams stay code blocks with a note saying so (see
  [Security](#security-in-plain-words)). They are never drawn in the page
  instead.
- An image at a web address is never loaded. Its alt text is shown.
- Raw HTML outside the renderer's short allowlist is dropped, and its text
  is kept.

## Saving, and changes made by others

Before every write the app reads the file again (spec 8.5). If another
program changed it since you opened it, nothing is written: the app says so
and lets you reload the file, or keep your text as a copy beside it, without
its review markers. The open document and its comments are checked for
changes every two seconds while the page is visible, and reloaded when you
have no unsaved changes.

When a sync tool has left conflict copies of a comments file (spec 8.3),
the app shows their lines and offers to merge them into the file; nothing
in the copies is changed. A conflict copy of a document is one more
document in the list: the app does not merge document text.

## What it touches on disk

Inside the folder, it writes only:

- Markdown documents (`.md`), outside folders whose names start with a dot;
- files inside `.mica` sidecar folders: each document's manifest and its
  comments file.

It moves, renames and deletes nothing, and it never writes through a
symbolic link. A copy of your text, when you ask for one, is a new document
beside the original.

Outside the folder, the local app uses only the command's configuration
directory (`MICADOCS_CONFIG_DIR`, or the platform's usual place for it):
it keeps your name in `desk.json` there, writes recipe approvals to the same
`approvals.jsonl` the command uses, and reads the command's run records. The
browser build writes nothing outside the folder you open except, in the
browser's own storage for the site, your name and your copy of the sample.

## Security, in plain words

Every document is treated as untrusted, whoever wrote it.

**The local server**

- It listens only on 127.0.0.1, so other machines cannot reach it.
- The address it prints holds a long random secret that works once. Your
  browser exchanges it for a session cookie that scripts cannot read and
  other sites cannot send. Every request needs that cookie.
- It refuses requests addressed to any other host name, changes coming from
  any other web page, and requests from other sites. It sends no headers
  that would let another site read its answers.
- Every page it sends carries the content security policy below: scripts,
  style sheets, fonts and workers from itself alone, no inline script, and
  no showing inside another page. A file from the folder is only ever sent
  to the app as bytes, never as a page of its own.
- It resolves every path to the real file, following symbolic links, and
  refuses one that leads outside the folder. It checks a file's size before
  reading it.
- It opens your browser by starting the platform's own opener directly,
  without a shell.
- The secret appears in the opener's command line while it starts, where
  other programs of the same user could see it. It works only once.

**Documents in the page**

- The reading view is the one place where the app's own code hands the
  browser a string to parse as HTML, and it does so in one function,
  `renderInto` ([src/app/rendered-html.ts](src/app/rendered-html.ts)). That
  function takes Markdown, calls `@micadocs/render` itself and inserts what
  comes back, so no other string can reach it. The editor package does the
  same in one place of its own: a table cell that is not being edited is
  the renderer's HTML for that cell's text, with raw HTML left as text.
- What the renderer guarantees
  ([its security model](../render/README.md#security-model)): it writes
  every tag itself and escapes the document's text; a link's address is a
  web address, a section of the same document or nothing; an image has an
  address only when the app answers for it; raw HTML passes an allowlist
  and is written out again from scratch, so a script, a frame, a form or a
  handler never comes through; no element gets an `id`.
- Everything drawn afterwards is built from elements and text by the
  package that draws it. Typeset math and every drawing pass a sanitizer
  that rebuilds them from closed lists. A chart is checked before it is
  compiled, and compiled in a worker, without `eval`. The editor builds the
  rest of its preview from elements and text, never from markup.
- A web link is opened by one function, after the editor package's
  navigation policy has parsed it: only an absolute `http:` or `https:`
  address opens, in a new tab that cannot reach back to the app and is not
  told where it came from. The browser itself follows no link in a
  document. Links to other documents open them in the app.
- An image is read from the folder through the app's own storage, which
  checks the path, the type and the size, and is shown from an address the
  page made (`blob:`), freed when the document closes. Nothing is loaded
  from an address a document names.
- The app asks no other site for anything. Its scripts, style sheets, the
  math fonts, the chart worker and the diagram frame are its own files.

**The diagram frame**

The diagram library (Mermaid) lays a diagram out in a live document, and a
browser asks for whatever that document's styles and elements name, before
any sanitizer sees the result. So the library never runs in the app's page.
It runs in the diagram frame of
[`@micadocs/diagrams`](../diagrams/README.md#the-diagram-frame): a hidden
frame, `sandbox="allow-scripts"`, which leaves its document no origin: no
cookie, no storage, and no way to reach the page except by the messages the
diagrams package checks. The page sends a diagram's source and the page's
colours, light or dark, and gets the drawing back as text, which goes
through the sanitizer like any other hostile text.

- The frame's document is a file of the app,
  [app/frame/diagram-frame.html](app/frame/diagram-frame.html), the same in
  both builds, with one script. It carries a policy of its own, and not the
  page's:

  ```
  default-src 'none'; script-src 'self'; style-src 'unsafe-inline'
  ```

  Nothing is loaded: no picture, font, style sheet, frame or request of any
  kind, from any origin, the app's own included. The only thing fetched is
  the frame's own script. Inline style is allowed because the library lays
  out under style elements it writes itself; with nothing loadable, a style
  can ask for nothing.
- The policy is in the document, as a `<meta>` element, so it holds in the
  browser build and wherever the file is served from. The local server also
  sends it as a response header (`FRAME_HEADER_POLICY` in
  [src/server/server.ts](src/server/server.ts)), with two things only a
  header can say:

  ```
  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; sandbox allow-scripts; frame-ancestors 'self'
  ```

  `sandbox` leaves the document no origin even when someone opens its
  address directly, and `frame-ancestors 'self'` lets only the app's own
  page show it. In both builds the policy is enforced, never only reported.
- The frame's script checks the document it finds itself in before it draws
  anything: no origin, and an enforced policy that loads nothing. Under any
  other policy, or none, it draws nothing and the block says "The diagram
  frame's document is not closed off". The browser tests serve the frame's
  document with no policy, with its policy only reported, with pictures let
  in, with scripts from anywhere and with the page's own policy: no diagram
  is drawn under any of them. The check works by asking for a picture that
  touches no network and seeing the browser refuse it, so the console shows
  one refused `data:` picture for each frame. That line is the check
  working.
- The frame's script is one classic script file,
  `diagram-frame-<hash>.js`, about 5.4 MB, loaded the first time a document
  has a diagram. A document with no origin can load a classic script from
  the address its page came from, but not a module without the server
  sending `Access-Control-Allow-Origin: *`, a header neither build sends
  for anything. So the script is not split into parts.
- The local server gives the frame's two files an address of its own
  making, `/frame/<random>/`, which it tells only the app's page. A
  document with no origin sends no cookie, so these two files are the one
  thing the server answers without the session cookie: the address stands
  in for it. It serves those two files there, for reading only, and nothing
  of your folder. It does not serve them at any other address, so the
  frame's document is never a page under the app's policy.
- The app has no diagram font of its own to hand the frame: a diagram is
  measured in the browser's own fonts in the frame, as it was in the page.

**The content security policy**

The policy is the second layer under all of that: if something above
failed, it still stops a script from running and a request from leaving.
Both builds carry the same one (`APP_POLICY` in
[src/server/server.ts](src/server/server.ts), where each directive's reason
is written down; the browser build's page repeats it, as far as a page
can).

```
default-src 'none'; script-src 'self'; style-src 'self';
style-src-elem 'self' 'unsafe-inline'; style-src-attr 'unsafe-inline';
img-src 'self' blob:; connect-src 'self'; font-src 'self'; base-uri 'none';
form-action 'none'; frame-ancestors 'none'; object-src 'none';
worker-src 'self'; frame-src 'self'; require-trusted-types-for 'script';
trusted-types micadocs-desk-render micadocs-desk-worker micadocs-render
micadocs-diagrams micadocs-editor
```

- Scripts come only from the app's own files: no inline script, no `eval`,
  no other origin, anywhere in the policy.
- Inline style is allowed, because drawn content needs it and nothing else
  does. Typeset math, charts, wireframes and diagrams are positioned with
  `style` attributes (`style-src-attr`). Each drawn diagram carries its
  sheet as a style element, cut down by the sanitizer to rules for that
  drawing alone (`style-src-elem`). The editor's own generated styles need
  neither: the editor lives in a shadow root, where they are constructed
  sheets. A style cannot run script, and with no other origin allowed it
  cannot send anything anywhere.
- Charts are compiled in a worker, a file of the app (`worker-src 'self'`).
- Diagrams are laid out in the diagram frame, a document of the app
  (`frame-src 'self'`). That is all the frame adds to the page's policy.
- Under Trusted Types, a string becomes HTML, or a worker's address, only
  through a named policy, and the page lists the five names that may
  exist. Each is made once, so the list has no `'allow-duplicates'`. No
  policy of the page makes script from a string, and there is no `default`
  policy: a string that reaches a parser with no named policy behind it is
  refused.

  | Policy | Whose | What it passes |
  |---|---|---|
  | `micadocs-desk-render` | the app ([src/app/rendered-html.ts](src/app/rendered-html.ts)) | The renderer's HTML that `renderInto` is inserting at that moment, and no other string. |
  | `micadocs-desk-worker` | the app ([src/app/page.ts](src/app/page.ts)) | The chart worker's one address, and no other. |
  | `micadocs-render` | [`@micadocs/render`](../render/README.md#trusted-types) | Raw HTML, and typeset math, on the way into the sanitizer's parser: a document of its own, where nothing runs and nothing loads. |
  | `micadocs-diagrams` | [`@micadocs/diagrams`](../diagrams/README.md#trusted-types) | A drawing's SVG on its way into the sanitizer's parser, likewise never the page. |
  | `micadocs-editor` | [`@micadocs/editor`](../editor/README.md#trusted-types) | The renderer's HTML for the one table cell being drawn at that moment. |

  With the diagram library in the frame, the page's policy dropped two
  names it used to list. `dompurify` was the policy of the library's own
  copy of the sanitizing library. `default` passed a string with no `<` in
  it, because the library writes each diagram's style sheet from a plain
  string. The browser tests show that nothing in either build makes or
  reaches either one any more. The frame's document does not enforce
  Trusted Types: nothing a document wrote can stay there or leave it except
  as the text of a drawing, which the page's sanitizer rebuilds.

The browser tests open a hostile document in both builds: script addresses,
raw HTML with handlers, an image with a script in it, math that tries to
link and load, charts with remote data, diagram labels with handlers. They
assert that nothing runs, nothing is asked of another origin and the app
keeps working. The page's policy itself stops two things there, both while
markup is being read in order to clean it, in a document where nothing
runs: a handler attribute in a diagram's label, and a `<base>` element. The
frame's policy stops the same handler where the library lays the label out.
Further documents hold diagrams that name an address to load, at another
origin and at the app's own: a node drawn as a picture, a participant's
icon, `url()` in a class definition, a theme value, a font name and a style
sheet in a directive. None is drawn, the test's other origin hears nothing,
the app's own origin is asked for nothing a diagram named, and the frame
asks for its document and its script and nothing else. In the app a
diagram's source is read before the library is handed it, and one that
names an address is refused there; the frame is the layer under that, which
does not depend on the reading being complete, and the diagrams package's
own browser tests try it with the reading switched off.

**The browser build**

- It is static files. The browser opens your folder directly; nothing is
  uploaded, and the page asks no other site for anything: no fonts, no
  analytics, no service worker.
- Its page carries the page's policy above in a `<meta>` element, without
  `frame-ancestors`. That directive does nothing in a `<meta>` element, and
  static files have no response headers of their own, so **the page itself
  cannot refuse to be shown inside another site's frame**. A site that
  serves the browser build should send one of these headers with it:

  ```
  Content-Security-Policy: frame-ancestors 'none'
  X-Frame-Options: DENY
  ```

  The local app is not affected: its server sends the whole policy as a
  header.
- A worker takes its policy from its own response, so a site that serves
  the build can send the whole policy above as a header, to cover the chart
  worker too. It must not send that header with `diagram-frame.html`: a
  document is under every policy it is given, and the frame's script
  refuses to draw under one that lets pictures load, as the page's does.
  For that one file a site can send the frame's own policy as a header,
  with `sandbox allow-scripts` added, as the local server does.

## The browser build

`pnpm build` also writes a static build of the same app, for a website: the
browser build. Its page and entry point are under `app/hosted` and
`src/app/main-hosted.ts`, and it is built to `dist/hosted`; those names are
older than this one. It is not part of the published package. It is the
same editor and reading view, and draws the same things. Its first screen
offers
**Open a folder**, which asks the browser to open a folder on your computer,
and **Try the sample**, which copies a small sample folder into the
browser's own storage; your copy of it stays there. Recipes are shown
read-only: an approval has to be kept outside the folder, where a recipe
runner on your computer can trust it, and a browser has nowhere outside the
folder to keep one. Approve recipes with the local app or the command.

**Which browsers can open a folder.** Opening a folder needs the browser's
File System Access interface, which desktop Chrome and Edge provide (from
version 86) and Firefox and Safari do not. The sample needs files a page can
write in the browser's own storage, which Chrome and Edge 86, Firefox 111
and Safari 26 or newer provide. Where neither works, the first screen says
so and shows the command for the local app.

## Development

```sh
pnpm install
pnpm build                                 # the server, the local app and the browser build
pnpm --dir packages/desk run test:e2e      # browser tests; build first
```

The browser tests drive a headless browser through the `playwright-core`
package, which needs its browser installed once; the `desk-browser` job in
[the CI workflow](../../.github/workflows/ci.yml) shows the command. Every
page they open records requests to any other origin, content security
policy violations and uncaught errors, and each suite ends by asserting
there were none, apart from the diagram frame's check of its own policy
where a diagram was drawn. What the frame's document reports is kept apart
from what the page reports. Besides a whole review in each build, they open
in both builds a document with math, a diagram, a chart, a wireframe and a
recipe, one diagram of each kind, the three diagrams the page's policy
would refuse, a table that they edit cell by cell, a document they suggest
changes in by typing, the hostile documents, and the diagram frame under
each wrong policy.

The sample folder is [`sample/`](sample): four short documents about an
invented project, with an open thread, a resolved thread, a suggested
replacement waiting for a decision, a recipe and one broken link. It is made
by `node scripts/make-sample.mjs`, through `@micadocs/core`'s own review
functions; a test fails when it drifts from what the script makes.

The published package has no runtime dependencies other than `@micadocs`
packages: the browser code is bundled, and what it is built from is listed
in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md), which
`node scripts/notices.mjs` writes and a test keeps up to date. Each build
also writes down the packages it was really made of (`dist/bundle-local.json`,
`dist/bundle-hosted.json` and, for the diagram frame's script,
`dist/bundle-frame.json`), and the same test checks that every one of
them is in the notices under a licence the app may be distributed with. The app's
first file is about 700 kB. The languages of fenced code, the math
typesetter, the chart worker and the diagram frame's script are files of
their own, loaded the first time a document needs them. The parts of the
diagram library that would draw in the page are still among the built
files, as the diagrams package's own entry brings them, and the app never
loads them.

How the pieces fit, for whoever changes them:

| File in `src/app` | What it is |
|---|---|
| `editor.ts`, `code-colours.ts` | Mounts `micaEditor` with its block previews and its tables, and adds history, keys, search and the colours of code. |
| `review-layer.ts` | What goes in the editor's `review` slot: `@micadocs/editor`'s review layer, told what it asks by the panels, with the app's own drawing of resolved threads. |
| `editor-host.ts` | The `EditorHost`: opening addresses, the clipboard, links, images, opening documents. |
| `folder-links.ts`, `doc-images.ts` | The host's answers, from the folder. |
| `reading.ts`, `rendered-html.ts` | The reading view, and the one function that inserts rendered HTML. |
| `page.ts`, `trusted.ts`, `content.css` | The content style sheet, the chart worker and the Trusted Types policies. |

## License

MIT. Third-party licences are in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). The bundled packages are
under permissive licences, with one exception to know about: the diagram
library lays some diagrams out with `elkjs`, which is under the Eclipse
Public License 2.0 (or, at your choice, GPL 3.0 or later). Its text is in
the notices file. `elkjs` is included unmodified and distributed under the
Eclipse Public License 2.0, and its source code is available under that
licence from its repository, <https://github.com/kieler/elkjs>, and from
the npm registry as `elkjs@0.12.2`. The math fonts the app carries are not under the licence
of the math typesetter's code: each font file names the SIL Open Font
License, Version 1.1, and the notices file has what the files say and that
licence's text.
