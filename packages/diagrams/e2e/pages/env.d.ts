// SPDX-License-Identifier: MIT
/** A worker of the build, imported for the address of its own file. The form is the test bundler's. */
declare module "*?worker&url" {
  const address: string;
  export default address;
}
