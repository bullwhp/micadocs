// SPDX-License-Identifier: MIT
/** The messages a page and its chart worker exchange. */

/** Page to worker. */
export type ChartWorkerRequest =
  | { kind: "fonts"; family: string; faces: Array<{ data: ArrayBuffer; style: string; weight: string; unicodeRange: string | null }> }
  | { kind: "render"; id: number; spec: Record<string, unknown>; config: Record<string, unknown> }
  | { kind: "measure"; id: number; font: string; texts: string[] };

/** Worker to page. */
export type ChartWorkerResponse =
  | { kind: "fonts"; ok: boolean }
  | { kind: "rendered"; id: number; svg: string; width: number; height: number }
  | { kind: "failed"; id: number; message: string }
  | { kind: "measured"; id: number; widths: number[] };
