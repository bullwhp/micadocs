// SPDX-License-Identifier: MIT
declare module "*.css";

/** The part of the bundler's `import.meta.glob` the app uses, to bundle the sample folder. */
interface ImportMeta {
  glob<T>(patterns: string | string[], options: { query?: string; import?: string; eager: true; exhaustive?: boolean }): Record<string, T>;
}

/** A file of the build, imported for its address. */
declare module "*?url" {
  const address: string;
  export default address;
}

/** A worker of the build, imported for the address of its own file. */
declare module "*?worker&url" {
  const address: string;
  export default address;
}
