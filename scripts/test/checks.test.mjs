// SPDX-License-Identifier: MIT
/**
 * The repository checks, each run against a small planted tree: a credential
 * shape must fail the secrets check, a listed term must fail the denylist
 * check, and neither may print what it found.
 *
 * The planted values are built from pieces, so this file holds no line the
 * secrets check would stop on.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { findSecrets } from "../check-secrets.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SECRETS = path.join(here, "..", "check-secrets.mjs");
const DENYLIST = path.join(here, "..", "check-denylist.mjs");

const PLANTED = {
  "private key block": ["-----BEGIN ", "RSA PRIVATE KEY", "-----"].join(""),
  "cloud access key id": ["AK", "IA", "ABCDEFGHIJKLMNOP"].join(""),
  "code host token": ["gh", "p_", "a".repeat(36)].join(""),
  "package registry token": ["np", "m_", "b".repeat(36)].join(""),
  "chat token": ["xo", "xb-", "1234567890-abcdefghij"].join(""),
  "payment key": ["sk", "_live_", "c".repeat(24)].join(""),
  "API key": ["AI", "za", "d".repeat(35)].join(""),
  "model provider key": ["sk", "-ant-", "e".repeat(48)].join(""),
  "signed web token": ["ey", "J", "f".repeat(12), ".ey", "J", "g".repeat(12), ".", "h".repeat(12)].join(""),
  "assigned secret": ["client_sec", "ret = \"", "a1b2c3d4e5f6a7b8c9d0e1f2", "\""].join(""),
};

/** A temporary git repository holding the given files; removed when the test ends. */
function tree(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "checks-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  execFileSync("git", ["init", "--quiet"], { cwd: dir });
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

const run = (script, cwd, env = {}) => spawnSync(process.execPath, [script], { cwd, env: { ...process.env, ...env }, encoding: "utf8" });

test("every credential shape is found, by kind", () => {
  for (const [kind, value] of Object.entries(PLANTED)) {
    const found = findSecrets(`first line\nconst x = ${value};\n`);
    assert.deepEqual(found, [{ line: 2, kind }], kind);
  }
});

test("a code host token that carries an id and a dotted part is found once, as that kind", () => {
  const value = ["gh", "s_", "12345_", "ey", "J", "a".repeat(14), ".ey", "J", "b".repeat(14), ".", "c".repeat(20)].join("");
  assert.deepEqual(findSecrets(`TOKEN=${value}`), [{ line: 1, kind: "code host token" }]);
});

test("ordinary text and the format's own tokens are not credentials", () => {
  const ordinary = [
    "The launch moves to <!--mica:c:q7Lw2RtY9pXa-->the second week of May<!--/mica:c:q7Lw2RtY9pXa-->.",
    'const token = "q7Lw2RtY9pXa";',
    'password: ""',
    "sha512-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef==",
    "uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2",
  ].join("\n");
  assert.deepEqual(findSecrets(ordinary), []);
});

test("the secrets check fails on a planted credential and does not print it", (t) => {
  const value = PLANTED["code host token"];
  const dir = tree(t, { "notes/setup.md": `# Setup\n\nexport TOKEN=${value}\n` });
  const r = run(SECRETS, dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /notes\/setup\.md:3: looks like a code host token/);
  assert.ok(!(r.stdout + r.stderr).includes(value));
});

test("the secrets check passes a clean tree", (t) => {
  const dir = tree(t, { "README.md": "# Notes\n\nNothing to see.\n" });
  const r = run(SECRETS, dir);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /secrets: ok \(1 files\)/);
});

test("the denylist check fails on a listed term, as a whole word in any case, and does not print it", (t) => {
  const dir = tree(t, { "docs/Plan.md": "# Plan\n\nWe met the OAKHOLLOW team.\n", "docs/Other.md": "An oakhollowed tree is not a match.\n" });
  const r = run(DENYLIST, dir, { MICADOCS_DENYLIST: "# customers\nOakhollow\n" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /denylist: match in docs\/Plan\.md:3/);
  assert.ok(!/Other\.md/.test(r.stderr));
  assert.ok(!/oakhollow/i.test(r.stdout + r.stderr));
});

test("the denylist check is skipped, and says so, when no list is set", (t) => {
  const dir = tree(t, { "docs/Plan.md": "# Plan\n" });
  const r = run(DENYLIST, dir, { MICADOCS_DENYLIST: "" });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /no list configured, skipped/);
});
