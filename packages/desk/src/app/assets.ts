// SPDX-License-Identifier: MIT
/**
 * The files of the build that the page asks for by address: the content
 * style sheet and the chart worker. Both are the bundler's to name, and both
 * are served from the page's own origin. Only the two entry points import
 * this module, so nothing else needs a bundler to load.
 */
import chartWorker from "@micadocs/diagrams/chart-worker?worker&url";
import styles from "./content.css?url";
import type { PageAssets } from "./page.js";

export const assets: PageAssets = { styles, chartWorker };
