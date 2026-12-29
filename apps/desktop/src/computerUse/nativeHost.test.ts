// @effect-diagnostics nodeBuiltinImport:off - isolated, synchronous extension fixtures.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";
import {
  PREVIOUS_CHROME_NATIVE_HOST,
  QAGENTS_CHROME_NATIVE_HOST,
  QAGENTS_DESKTOP_PROFILE,
} from "@t3tools/shared/munimComputerUse";
import { nativeHostRegistrationEnv } from "./nativeHost.ts";

it("keeps the active Chrome worker connected on upgrade without adding aliases on clean installs", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "qagents-host-"));
  const profile = () => JSON.parse(nativeHostRegistrationEnv(dir).COMPUTER_USE_PROFILE);
  try {
    assert.deepEqual(profile(), QAGENTS_DESKTOP_PROFILE);
    const extension = NodePath.join(dir, "chrome-extension");
    const worker = NodePath.join(extension, "background.js");
    NodeFS.mkdirSync(extension);
    NodeFS.writeFileSync(worker, JSON.stringify([PREVIOUS_CHROME_NATIVE_HOST, "unknown.host"]));
    assert.deepEqual(profile(), {
      ...QAGENTS_DESKTOP_PROFILE,
      nativeHostNames: [QAGENTS_CHROME_NATIVE_HOST, PREVIOUS_CHROME_NATIVE_HOST],
    });
    NodeFS.writeFileSync(worker, JSON.stringify([QAGENTS_CHROME_NATIVE_HOST]));
    assert.deepEqual(profile(), QAGENTS_DESKTOP_PROFILE);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});
