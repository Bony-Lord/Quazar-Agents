// @effect-diagnostics nodeBuiltinImport:off - one-shot child process from Electron main.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  MUNIM_COMPUTER_USE_EXTENSION_DIR,
  PREVIOUS_CHROME_NATIVE_HOST,
  qagentsDesktopProfileEnv,
} from "@t3tools/shared/munimComputerUse";

import { resolveDesktopMcpBinaryPathSync } from "../computerHistory/resolveBinary.ts";

let registration: Promise<boolean> | undefined;

// Chrome may still run the old worker until the next browser restart. Inspect
// the app-owned copy before updating it. Never take a host name from disk.
export function nativeHostRegistrationEnv(stateDir?: string) {
  if (stateDir) {
    try {
      const worker = NodePath.join(stateDir, MUNIM_COMPUTER_USE_EXTENSION_DIR, "background.js");
      const info = NodeFS.lstatSync(worker, { throwIfNoEntry: false });
      if (
        info?.isFile() &&
        info.size <= 2_000_000 &&
        NodeFS.readFileSync(worker, "utf8").includes(PREVIOUS_CHROME_NATIVE_HOST)
      ) {
        return qagentsDesktopProfileEnv({ includePreviousHost: true });
      }
    } catch {
      // An unreadable old copy must not prevent the new host from registering.
    }
  }
  return qagentsDesktopProfileEnv();
}

export function ensureChromeNativeHostRegistered(stateDir?: string): Promise<boolean> {
  if (process.env.T3CODE_DESKTOP_ISOLATED_LAUNCH === "true") return Promise.resolve(false);
  registration ??= new Promise((resolve) => {
    const binary = resolveDesktopMcpBinaryPathSync();
    if (!binary) {
      resolve(false);
      return;
    }
    NodeChildProcess.execFile(
      binary,
      ["install-native-host", "--binary", binary],
      { env: { ...process.env, ...nativeHostRegistrationEnv(stateDir) }, timeout: 15_000 },
      (error, _stdout, stderr) => {
        if (error) {
          process.stderr.write(
            `[computer-use] native host registration failed: ${stderr || error.message}\n`,
          );
        }
        resolve(!error);
      },
    );
  });
  return registration;
}
