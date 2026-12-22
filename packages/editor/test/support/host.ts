// SPDX-License-Identifier: MIT
/** A host for tests: every call is recorded, and nothing leaves the test. */
import { vi, type Mock } from "vitest";
import type { EditorHost } from "../../src/host.js";

export interface TestHost extends EditorHost {
  openLink: Mock<(url: string) => void>;
  writeClipboard: Mock<(text: string, html?: string) => Promise<boolean>>;
}

/** A host whose required members are mocks, with the optional members given in `extra`. */
export function testHost(extra: Omit<Partial<EditorHost>, "openLink" | "writeClipboard"> = {}): TestHost {
  return {
    openLink: vi.fn<(url: string) => void>(),
    writeClipboard: vi.fn<(text: string, html?: string) => Promise<boolean>>().mockResolvedValue(true),
    ...extra,
  };
}
