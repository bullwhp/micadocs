// SPDX-License-Identifier: MIT
/**
 * What a renderer rejects with. They stand in a module of their own so that
 * a renderer can be loaded without the registry, which names every renderer.
 */

/** A source the renderer refused, with the 1-based line it named, if it named one. */
export class DiagramSyntaxError extends Error {
  constructor(
    message: string,
    readonly line: number | null,
  ) {
    super(message);
    this.name = "DiagramSyntaxError";
  }
}

/**
 * A failure that says nothing about the source, such as a chart that ran out
 * of time on a busy machine. It is shown like any error but never cached, so
 * the next draw tries again.
 */
export class DiagramTransientError extends DiagramSyntaxError {
  constructor(message: string) {
    super(message, null);
    this.name = "DiagramTransientError";
  }
}
