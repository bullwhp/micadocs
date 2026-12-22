# @micadocs/desk

## 0.2.1

### Patch Changes

- 82ec3a6: The READMEs give the npm install line for each package, now that the packages are on the registry. Nothing in the code changes.
- Updated dependencies [82ec3a6]
  - @micadocs/core@0.3.1
  - @micadocs/cli@0.3.1

## 0.2.0

### Minor Changes

- 83d4a13: Diagrams are laid out in the diagrams package's sandboxed frame, in both builds, and never in the app's page. The frame's document is a file of the app with a policy of its own (`default-src 'none'; script-src 'self'; style-src 'unsafe-inline'`), carried in the document and, from the local server, also sent as a header with `sandbox allow-scripts`; its script is one classic file. The page's policy gains `frame-src 'self'` and loses the Trusted Types names `dompurify` and `default`, and the app no longer makes a default policy. Icons, math in a sequence diagram and a sequence actor's links are now drawn. A diagram that names an address to load shows a note in place of a drawing, and a frame whose document does not carry its policy draws nothing.
- 3066a85: The review app becomes the editor. Its source editor is now `@micadocs/editor`'s live preview, with the block previews for math, diagrams, charts, wireframes and recipe cards, and with history, the default keys and search added by the app. Its preview is now a reading view rendered by `@micadocs/render`, with math typeset, `mermaid`, `vega-lite` and `wirelith` fences drawn by `@micadocs/diagrams` and the recipe block shown as its card. Links between documents of the folder (relative paths and `[[Name]]`, with sections) are resolved by the format's own rules and open in the app, web links open through the editor package's navigation policy in a new tab with no opener and no referrer, and images are shown from the folder as object URLs that are freed when the document closes. A file that is not a Markdown document the app may write opens read-only. A table is drawn as a grid and edited cell by cell, with `@micadocs/editor`'s `tableEditing`: the file keeps the pipe table it had, and editing a cell changes that cell's text only. Review inside the editor is `@micadocs/editor`'s own review layer: markers are hidden and thread text is drawn in paragraphs and in table cells, a deletion that cuts one marker of a pair takes its partner too, and a new "Suggest as you type" mode turns typing into suggestions written by the format's own placement rules, each given its thread record under the person's name when the text is saved. Putting the cursor in a thread's text makes its card the current one, where a suggestion is accepted or rejected. The panels remain where threads are kept: comments, replies, decisions, problems, recipes, the stale-document check, line endings and both builds work as before. The package no longer depends on `@micadocs/codemirror` directly.
  
  The content security policy changes with what is drawn, and stays without inline script, `eval` or any other origin: `style-src-attr 'unsafe-inline'` and `style-src-elem 'self' 'unsafe-inline'` for sanitized math and drawings, `worker-src 'self'` for the chart worker, and `require-trusted-types-for 'script'` with seven named Trusted Types policies, each made once: the app's two (`micadocs-desk-render` for the renderer's HTML, `micadocs-desk-worker` for the chart worker's address), one for each package it draws with (`micadocs-render`, `micadocs-diagrams`, `micadocs-editor`), the diagram library's `dompurify`, and a `default` rule that passes only a string with no `<` in it, set as an element's content. Under that rule the diagram library's icons, math in a sequence diagram and links on a sequence diagram's actor are refused and show a note. The renderer's HTML reaches the page through one function. The app's bundle now carries the math fonts and a chart worker as files of its own, and THIRD-PARTY-NOTICES.md lists everything it is built from. The empty state has one plain link to hosted Mica.
  
  The static build is now called the browser build in the README and in the code's comments; its files keep their names. Until the first release, the first screen and the README show the command that starts the app from a checkout. The README says that the browser build's page cannot refuse to be framed by itself, and which header a site serving it should send.
  
  THIRD-PARTY-NOTICES.md now states the licence each math font names for itself, the SIL Open Font License 1.1, with that licence's text, and lists the bundler's helpers and the notice files of bundled packages. Each build writes down the packages it was made of, and a test checks that the notices list every one of them under a licence the app may be distributed with.
- 3e2f998: The project is now Mica Docs and the format is called Mica Markdown. Packages move to the `@micadocs` scope, the command is `micadocs` (with `micadocs-mcp` and `micadocs-desk`), environment variables start with `MICADOCS_`, the default configuration folder is named `micadocs`, and `AquaMarkError` is `MicaDocsError`. The earlier command names stay installed as aliases. The format itself is unchanged: markers, sidecar layout and the manifest's `aquamark` key are as before, so existing files stay valid.

### Patch Changes

- 3528722: The README says how the review app relates to hosted Mica, that its browser build is the same app as static files, and that a conflict copy of a document is not merged.
- 7bb4fd3: The notice that a typed suggestion's record could not be written now names the document and gives the reason of a record that is still unwritten, never one that has recovered or another document's, and it is written only when what it says changes, so a screen reader announces a failure once and not at every retry. THIRD-PARTY-NOTICES.md and the README state, for `elkjs`, that it is included unmodified under the Eclipse Public License 2.0 and where its source code is available, and a test requires that statement for every bundled package under that licence.
- 7b6f099: Suggesting as you type is more dependable. A suggestion typed while a save is under way gets its thread record with the save that writes it, instead of none. A record that could not be written is written as soon as it can be, at the app's next check, without another save and also after the person has gone to another document or reloaded; the banner says so. After a reload or a change of document, putting the cursor in a thread again makes its card the current one again. While suggesting, a change to a table's rows or columns is refused with words that say why and what to do, and the README says that such a change is an ordinary edit, made with suggest mode off.
- dc18b32: The records of suggestions typed in suggest mode are kept by rules that hold whatever happens between a save, a check and a change of document. A typed suggestion is forgotten only once its record exists, so one typed into a document that was reopened while an older record was being written is no longer lost. A record that has failed is reported in a notice of its own, which stays through other messages and other documents until the record is written, and which a record merely put off, because more than one comments folder claims the document, does not clear. Records are retried at every check, also while the open document waits on a change made to its file by another program. The words for a change refused in a table while suggesting are now true of an edit that runs from one cell into another as well as of the table's own controls.
- Updated dependencies [f3b3466]
- Updated dependencies [3e2f998]
  - @micadocs/core@0.3.0
  - @micadocs/cli@0.3.0

## 0.1.1

### Patch Changes

- d1565d6: `aquamark-desk` now says plainly why it could not start: there is no folder at the path given, the path is a file rather than a folder, the folder cannot be read, or the port given with `--port` is already in use (with how to choose another). It used to print only an error code, such as `could not start (ENOENT)`.

## 0.1.0

### Minor Changes

- 09e76d6: The hosted build can now try a sample folder: "Try the sample" copies four short documents about an invented project, with open and resolved threads, a suggestion waiting for a decision, a recipe and a broken link, into the browser's own storage, and keeps the person's copy there. When the browser cannot open a folder, the first screen says so, keeps the sample where it can, and shows the command for the local app.
- 9671a73: Add the review features to the app: comment on a selection, reply, resolve and reopen; suggest a replacement, deletion or insertion, and accept or reject it; see who holds a claim on a thread and until when; merge conflict copies of a comments file when offered. A Problems panel shows what the command's `check` reports, and a Recipe panel shows each recipe's schedule in words; the local app can approve a recipe with the command's own records. Every write goes through `@aquamark/core` and is refused, writing nothing, when the document changed on disk.
- 78e6193: Add the `aquamark-desk` command, which starts the review app on this machine for one folder: a server on 127.0.0.1 only, reached through a printed address whose single-use secret is exchanged for a session cookie. It refuses requests for any other Host, changes from any other Origin, and every path that leaves the folder, symbolic links included; it writes only Markdown documents and sidecar files, deletes nothing, and keeps the person's name, and reads the command's approval and run records, in the command's configuration directory.
- 410e2b5: Add @aquamark/desk, a small web app for reviewing a folder of Markdown documents. This first part has the storage interface the app is built on, with backends for a folder opened in the browser and for the browser's origin-private file system, and the app shell: the folder's documents, the source editor with markers hidden, a preview that treats every document as untrusted, and saving that refuses to overwrite a file another program changed.

### Patch Changes

- e37adb0: The hosted app offers the sample only where the browser can write files in its own storage, and the package's README now covers what the app is and is not, how to start it, what it touches on disk, its security model in plain words, and which browsers can open a folder.
