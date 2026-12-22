// SPDX-License-Identifier: MIT
/** One heading of a document, as an outline lists it. */
export interface OutlineHeading {
  /** 1 to 6. */
  level: number;
  /** The text shown: markers left out and inline Markdown flattened. */
  text: string;
  /** Offset of the heading's first character, its `#`. The editor scrolls to this. */
  from: number;
  /** 1-based line number. */
  line: number;
  /** 0-based place among the document's headings. A rendered view scrolls to this. */
  index: number;
}
