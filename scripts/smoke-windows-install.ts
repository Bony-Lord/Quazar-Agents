// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- Release checks exercise the installed Electron process and localhost update feed.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import type { DesktopBridge } from "@t3tools/contracts";
import { _electron as electron, type Page } from "playwright-core";

const { values } = NodeUtil.parseArgs({
  options: {
    executable: { type: "string" },
    version: { type: "string" },
    from: { type: "string" },
    profile: { type: "string" },
    feed: { type: "string" },
    scenario: { type: "string" },
  },
});
const { executable, version, from, profile, feed, scenario } = values;
if (
  !executable ||
  !version ||
  !profile ||
  !["clean", "upgrade", "reopen"].includes(scenario ?? "")
) {
  throw new Error("Specify an executable, profile, version and clean, upgrade or reopen scenario.");
}
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Expected a stable version.");
const upgrading = scenario === "upgrade";
const timeout = 90_000;
// Use the very same data root as a launch from the Windows Start menu.
const t3Home = NodePath.resolve(profile);
const data = NodePath.join(t3Home, "userdata");
const marker = "The release opens and shows this thread.";
const title = "Release launch check";
const payload = "Quazar-Agents-" + version + "-x64.exe";
const served = new Set<string>();

// Always use the output bytes, including the published checksum. An unknown
// URL must not expose arbitrary files from the build directory.
async function startFeed(directory: string) {
  const files = new Map(
    ["latest.yml", payload, payload + ".blockmap"].map((name) => [
      "/" + name,
      NodePath.resolve(directory, name),
    ]),
  );
  const listener = NodeHttp.createServer((request, response) => {
    const key = request.url?.split("?")[0] ?? "";
    const file = files.get(key);
    if (!file || (request.method !== "GET" && request.method !== "HEAD")) {
      response.writeHead(404).end();
      return;
    }
    const size = NodeFS.statSync(file).size;
    response.writeHead(200, { "content-length": size, "content-type": "application/octet-stream" });
    if (request.method === "HEAD") return response.end();
    served.add(key);
    NodeFS.createReadStream(file)
      .on("error", (error) => response.destroy(error))
      .pipe(response);
  });
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => resolve());
  });
  return listener;
}

async function verifyWindow(page: Page, expected: string, history: boolean) {
  await page.locator("#boot-shell").waitFor({ state: "detached", timeout });
  await page.waitForFunction(
    () => {
      const bridge = (window as unknown as { desktopBridge?: DesktopBridge }).desktopBridge;
      return (
        !!bridge?.getLocalEnvironmentBootstraps()?.length &&
        (document.querySelector<HTMLElement>("#root")?.innerText.trim().length ?? 0) > 10
      );
    },
    undefined,
    { timeout },
  );
  const state = await page.evaluate(() =>
    (window as unknown as { desktopBridge: DesktopBridge }).desktopBridge.getUpdateState(),
  );
  NodeAssert.equal(state.currentVersion, expected, "Unexpected version of the installed app");
  if (history) {
    const row = page.locator("li[data-thread-item]", { hasText: title });
    await row.waitFor({ timeout });
    NodeAssert.equal(await row.count(), 1, "Duplicate restored thread");
    await row.click();
    await page.getByText(marker, { exact: true }).waitFor({ timeout });
    NodeAssert.equal(
      await page.getByText(marker, { exact: true }).count(),
      1,
      "Duplicate restored answer",
    );
  } else {
    await page.evaluate(() => {
      window.location.hash = "/settings/general";
    });
    await page
      .getByLabel(/^(Language|Язык)$/)
      .first()
      .waitFor({ timeout });
  }
}

async function update(page: Page, target: string) {
  const current = await page.evaluate(() =>
    (window as unknown as { desktopBridge: DesktopBridge }).desktopBridge.checkForUpdate(),
  );
  if (!current.state.enabled || current.state.status === "error")
    throw new Error("Updater unavailable: " + current.state.message);
  await page.waitForFunction(
    async (expected) => {
      const state = await (
        window as unknown as { desktopBridge: DesktopBridge }
      ).desktopBridge.getUpdateState();
      if (state.status === "error") throw new Error("Update check failed: " + state.message);
      return state.availableVersion === expected || state.downloadedVersion === expected;
    },
    target,
    { timeout },
  );
  const result = await page.evaluate(async (expected) => {
    const bridge = (window as unknown as { desktopBridge: DesktopBridge }).desktopBridge;
    const state = await bridge.getUpdateState();
    return state.status === "available" ? (await bridge.downloadUpdate(expected)).state : state;
  }, target);
  if (result.status === "error") throw new Error("Update download failed: " + result.message);
  await page.waitForFunction(
    async (expected) => {
      const state = await (
        window as unknown as { desktopBridge: DesktopBridge }
      ).desktopBridge.getUpdateState();
      if (state.status === "error") throw new Error("Update failed: " + state.message);
      return state.downloadedVersion === expected && state.status === "downloaded";
    },
    target,
    { timeout: 150_000 },
  );
  NodeAssert.ok(
    served.has("/latest.yml") && served.has("/" + payload),
    "Updater did not fetch the candidate",
  );
  console.log(
    "The previous installed version downloaded and verified " + payload + " via its updater.",
  );
  const accepted = await page
    .evaluate(
      (expected) =>
        (window as unknown as { desktopBridge: DesktopBridge }).desktopBridge.installUpdate(
          expected,
        ),
      target,
    )
    .catch((error: unknown) => {
      if (!page.isClosed()) throw error;
      return undefined;
    });
  if (accepted && !accepted.accepted)
    throw new Error("Installation declined: " + accepted.state.message);
}

if (
  process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
  process.env.GITHUB_REPOSITORY !== "Bony-Lord/Quazar-Agents" ||
  Effect.runSync(Effect.service(HostProcess.Platform)) !== "win32" ||
  !process.env.USERPROFILE ||
  NodePath.relative(
    NodePath.join(
      process.env.USERPROFILE,
      upgrading && from && /^0\.(?:1\.|2\.0$)/.test(from) ? ".mt" : ".qagents",
    ),
    t3Home,
  ) !== ""
)
  throw new Error(
    "Installed lifecycle checks require the disposable Windows runner's own Quazar Agents profile.",
  );
if (upgrading && (!from || !feed)) throw new Error("Missing prior version or update feed.");
if (scenario !== "reopen") {
  // Never reuse, reset or overwrite an existing profile.
  NodeFS.mkdirSync(profile);
  NodeFS.mkdirSync(data, { recursive: true });
  if (upgrading)
    NodeFS.copyFileSync(
      NodePath.join(import.meta.dirname, "fixtures", "desktop-launch", "qagents-statev2.sqlite"),
      NodePath.join(data, "statev2.sqlite"),
      NodeFS.constants.COPYFILE_EXCL,
    );
}
const server = upgrading && feed ? await startFeed(feed) : undefined;
const address = server?.address();
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^(?:MTCODE_|QAGENTS_|T3CODE_|CODEX_|GH_TOKEN$|GITHUB_TOKEN$|ELECTRON_RUN_AS_NODE$)/i.test(
          key,
        ),
    ),
  ),
  CODEX_HOME: NodePath.resolve(profile, "codex"),
  // The installed upgrade source may still read the old environment.
  MTCODE_IMPORT_ALL_HISTORY: "0",
  MTCODE_CHROME_EXTENSION_AUTOINSTALL: "0",
  QAGENTS_IMPORT_ALL_HISTORY: "0",
  QAGENTS_CHROME_EXTENSION_AUTOINSTALL: "0",
  T3CODE_TELEMETRY_ENABLED: "false",
  ...(address && typeof address !== "string"
    ? {
        T3CODE_DESKTOP_MOCK_UPDATES: "true",
        T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT: String(address.port),
      }
    : { T3CODE_DISABLE_AUTO_UPDATE: "true" }),
};

async function launch(installed: string, expected: string, remember: boolean, upgradeTo?: string) {
  const app = await electron.launch({ executablePath: installed, env, timeout });
  const child = app.process();
  try {
    const page = await app.firstWindow({ timeout });
    await verifyWindow(page, expected, scenario !== "clean");
    if (remember) {
      await page.evaluate(async () => {
        const bridge = (window as unknown as { desktopBridge: DesktopBridge }).desktopBridge;
        const settings = await bridge.getClientSettings();
        await bridge.setClientSettings({ ...settings, wordWrap: false } as Parameters<
          DesktopBridge["setClientSettings"]
        >[0]);
      });
    }
    const wrapped = await page.evaluate(
      async () =>
        (
          await (
            window as unknown as { desktopBridge: DesktopBridge }
          ).desktopBridge.getClientSettings()
        )?.wordWrap,
    );
    NodeAssert.equal(wrapped, false, "User preference missing after launch");
    console.log(
      "Verified installed " +
        expected +
        " with a responsive window, local environment and " +
        (scenario === "clean" ? "settings." : "the original chat and preferences."),
    );
    if (upgradeTo) {
      await Promise.all([app.waitForEvent("close", { timeout: 240_000 }), update(page, upgradeTo)]);
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) await app.close();
  }
}
try {
  await launch(
    executable,
    upgrading ? from! : version,
    scenario !== "reopen",
    upgrading ? version : undefined,
  );
  if (scenario === "clean") await launch(executable, version, false);
} finally {
  server?.close();
  server?.closeAllConnections();
}
// The closed Electron transport on Windows may still own a native handle.
process.exit(0);
