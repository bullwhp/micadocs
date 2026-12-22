// SPDX-License-Identifier: MIT
/**
 * A small style sheet for hydrated blocks, for a host that has none of its
 * own. Nothing adds it to the page: put it in a `<style>` element, or copy
 * the rules into your own sheet and change them.
 *
 * One rule is a security control and belongs in a host's own sheet too:
 * `contain: paint` on the element that holds a drawing. Whatever a drawing's
 * style sheet or attributes ask for, nothing of the drawing is then painted,
 * or takes a click, outside that element.
 */
export const DIAGRAM_STYLES = `
pre.diagram-block { position: relative; }
pre.diagram-block[data-diagram-state="rendered"] { background: transparent; border: 0; padding: 0; overflow: visible; }
pre.diagram-block > .diagram-view { overflow-x: auto; contain: paint; }
pre.diagram-block > .diagram-view > svg { display: block; max-width: none; margin: 0 auto; }
pre.diagram-block > .diagram-error { margin-top: 8px; font: 0.85em/1.4 system-ui, sans-serif; white-space: pre-wrap; color: #b3261e; }
pre.diagram-block > .diagram-actions { position: absolute; top: 6px; right: 6px; display: flex; gap: 4px; opacity: 0; transition: opacity 0.12s; }
pre.diagram-block:hover > .diagram-actions, pre.diagram-block > .diagram-actions:focus-within { opacity: 1; }
pre.diagram-block:not([data-diagram-state="rendered"]) > .diagram-actions [data-needs-render] { display: none; }
pre.diagram-block .diagram-action { display: inline-flex; align-items: center; padding: 4px 6px; border: 1px solid rgba(128, 128, 128, 0.4); border-radius: 6px; background: rgba(255, 255, 255, 0.9); color: #211f26; font: 12px/1 system-ui, sans-serif; cursor: pointer; }
@media (hover: none) { pre.diagram-block > .diagram-actions { opacity: 1; } }
@media print { pre.diagram-block > .diagram-actions { display: none; } }
`;
