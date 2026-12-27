// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off -- The menu timeout runs inside Electron.
// Launches a packaged desktop app against a seeded T3 home, opens a thread, and checks its
// messages render. Release jobs run it so a build whose backend or bundle cannot start fails
// before it is published.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as NodeChildProcess from "node:child_process";
import { processTreePids } from "./lib/dev-memory-limit.ts";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import { _electron, type ElectronApplication } from "playwright-core";

// A snapshot from an older build on purpose: the packaged server must migrate it forward, as it
// does for every upgrading user. It holds one project and two threads, nothing else.
const platform = Effect.runSync(Effect.service(HostProcess.Platform));
const FIXTURE_DB = NodePath.join(import.meta.dirname, "fixtures/desktop-launch/statev2.sqlite");
const THREAD_TITLE = "Release launch check";
const THREAD_MESSAGE = "The release opens and shows this thread.";
const STEP_TIMEOUT_MS = 60_000;

const { values } = NodeUtil.parseArgs({
  options: {
    executable: { type: "string" },
    // An unpackaged app directory for a plain Electron executable, as PR CI runs it.
    app: { type: "string" },
    "fixture-db": { type: "string", default: FIXTURE_DB },
    "artifacts-dir": { type: "string" },
    "check-account-menu": { type: "boolean" },
    "check-direct-chat": { type: "boolean" },
    "capture-workspace": { type: "boolean" },
    "check-floating-panel": { type: "boolean" },
    "measure-tree": { type: "boolean" },
    "compare-memory": { type: "boolean" },
    "check-workspace": { type: "boolean" },
  },
});
const executable = values.executable;
if (!executable)
  throw new Error(
    "Usage: smoke-desktop-app.ts --executable <app> [--app <dir>] [--fixture-db <file>] [--artifacts-dir <dir>]",
  );
const artifactsDir = NodePath.resolve(values["artifacts-dir"] ?? "desktop-launch-check");

const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-desktop-launch-"));
const t3Home = NodePath.join(home, "t3");
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) =>
      !/^(?:CODEX_|MTCODE_|T3CODE_(?:THREAD_|CLI_PATH|DESKTOP_HOST_SCOPE)|ELECTRON_RUN_AS_NODE)/i.test(
        key,
      ),
  ),
);
NodeFS.mkdirSync(NodePath.join(home, "codex"), { recursive: true });
NodeFS.mkdirSync(NodePath.join(t3Home, "userdata"), { recursive: true });
const database = NodePath.join(t3Home, "userdata/statev2.sqlite");
NodeFS.copyFileSync(values["fixture-db"], database);
if (values["check-direct-chat"]) {
  // The archived fixture points at a Unix path that won't exist on a clean runner.
  // Rebase only the private copy so opening a real provider session has a valid cwd.
  const workspace = NodePath.join(home, "workspace");
  NodeFS.mkdirSync(workspace);
  const db = new NodeSqlite.DatabaseSync(database);
  try {
    const result = db
      .prepare("UPDATE projection_projects SET workspace_root = ? WHERE workspace_root = ?")
      .run(workspace, "/tmp/t3-launch-check-workspace");
    if (result.changes !== 1) throw new Error("Missing launch-check workspace in the fixture.");
  } finally {
    db.close();
  }
}
const directModel = "mt-loopback-test";
const question = "Return the local test marker";
const answer = "MT loopback reply verified";
const measureWorkload =
  values["measure-tree"] && platform === "win32" && values["check-direct-chat"];
const requestCount = measureWorkload ? 3 : 1;
const workloadSamples: number[] = [];
const marker = (text: string, index: number) => (requestCount === 1 ? text : `${text} #${index}`);

function measureProcessTree(label: string): number {
  const root = app?.process().pid;
  if (!root) throw new Error("Missing packaged app PID");
  // Private working set counts resident pages once, including the Node server.
  const rows = JSON.parse(
    NodeChildProcess.execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -Property Name,IDProcess,CreatingProcessID,WorkingSetPrivate,WorkingSet | Select-Object Name,IDProcess,CreatingProcessID,WorkingSetPrivate,WorkingSet | ConvertTo-Json -Compress",
      ],
      { windowsHide: true, encoding: "utf8", timeout: 15000 },
    ),
  ) as Array<{
    Name: string;
    IDProcess: number;
    CreatingProcessID: number;
    WorkingSetPrivate: number;
    WorkingSet: number;
  }>;
  const ids = processTreePids(
    root,
    rows.map((row) => ({ pid: row.IDProcess, ppid: row.CreatingProcessID })),
  );
  const tree = rows.filter((row) => ids.has(row.IDProcess));
  if (!tree.some((row) => row.IDProcess === root))
    throw new Error("App missing in Windows memory counters");
  const privateMiB = tree.reduce((sum, row) => sum + Number(row.WorkingSetPrivate), 0) / 1048576;
  if (!(privateMiB > 0)) throw new Error("No private working set data");
  NodeFS.writeFileSync(
    NodePath.join(artifactsDir, "tree-memory-" + label + ".json"),
    JSON.stringify(tree, null, 2),
  );
  console.log("App tree at " + label + ", private working set (MiB)", Math.round(privateMiB));
  return privateMiB;
}
const received: Array<{ model?: string; messages?: Array<{ role: string; content: string }> }> = [];
const loopback = values["check-direct-chat"]
  ? NodeHttp.createServer((request, response) => {
      if (
        request.method !== "POST" ||
        request.url !== "/v1/chat/completions" ||
        request.headers.authorization
      ) {
        response.writeHead(400).end();
        return;
      }
      let payload = "";
      request.setEncoding("utf8");
      request.on("data", (chunk: string) => {
        payload += chunk;
        if (payload.length > 200_000) request.destroy();
      });
      request.on("end", () => {
        try {
          received.push(JSON.parse(payload));
          // Capture the entire process tree while MT is waiting for each response.
          if (measureWorkload) {
            workloadSamples.push(measureProcessTree(`request-${received.length}`));
          }
          response.writeHead(200, { "Content-Type": "application/json" });
          response.end(
            JSON.stringify({
              choices: [
                { message: { role: "assistant", content: marker(answer, received.length) } },
              ],
            }),
          );
        } catch {
          response.writeHead(400).end();
        }
      });
    })
  : undefined;
if (loopback) {
  await new Promise<void>((resolve, reject) => {
    loopback.once("error", reject);
    loopback.listen(0, "127.0.0.1", resolve);
  });
}
const endpoint = loopback?.address();
if (values["check-account-menu"] || loopback) {
  NodeFS.writeFileSync(
    NodePath.join(t3Home, "userdata/settings.json"),
    JSON.stringify({
      providerInstances: {
        ...(endpoint && typeof endpoint !== "string"
          ? {
              "gateway-local-test": {
                driver: "acpRegistry",
                displayName: "Local release API",
                enabled: true,
                accountTier: "local",
                routingRole: "excluded",
                config: {
                  source: "local",
                  directChat: {
                    service: "loopback",
                    baseUrl: `http://127.0.0.1:${endpoint.port}/v1`,
                  },
                  customModels: [directModel],
                },
              },
            }
          : {}),
        "codex-release-check": {
          driver: "codex",
          displayName: "Release fixture account",
          enabled: true,
          config: { setupMode: "existing", isolatedLogin: true },
        },
      },
    }),
  );
}

let step = "launching the app";
let app: ElectronApplication | undefined;
try {
  app = await _electron.launch({
    executablePath: executable,
    // Linux CI runners do not allow the Chromium sandbox's user namespaces.
    args: [
      ...(values.app ? [NodePath.resolve(values.app)] : []),
      "--no-sandbox",
      ...(values["compare-memory"] ? ["--js-flags=--optimize-for-size"] : []),
    ],
    // HOME stays real: on macOS a fake HOME has no login keychain, and safeStorage blocks the
    // main process on a keychain dialog. macOS keeps its Electron profile in the runner's HOME.
    env: {
      ...cleanEnv,
      CODEX_HOME: NodePath.join(home, "codex"),
      MTCODE_IMPORT_ALL_HISTORY: "0",
      T3CODE_DESKTOP_ISOLATED_LAUNCH: "true",
      MTCODE_CHROME_EXTENSION_AUTOINSTALL: "0",
      ...(platform === "win32"
        ? {
            APPDATA: NodePath.join(home, "Roaming"),
            LOCALAPPDATA: NodePath.join(home, "Local"),
          }
        : {}),
      XDG_CONFIG_HOME: NodePath.join(home, ".config"),
      XDG_DATA_HOME: NodePath.join(home, ".local/share"),
      T3CODE_HOME: t3Home,
      T3CODE_TELEMETRY_ENABLED: "false",
      T3CODE_DISABLE_AUTO_UPDATE: "true",
    },
    timeout: STEP_TIMEOUT_MS,
  });
  // A backend that never starts leaves no window, or only the "could not start" window, so the
  // thread wait below fails either way and its screenshot shows the startup error.
  step = "waiting for the first window";
  const page = await app.firstWindow({ timeout: STEP_TIMEOUT_MS });
  try {
    step = `finding "${THREAD_TITLE}" in the sidebar`;
    const thread = page.locator("li[data-thread-item]", { hasText: THREAD_TITLE });
    await thread.waitFor({ timeout: STEP_TIMEOUT_MS });
    step = "opening the thread";
    await thread.click();
    await page.getByText(THREAD_MESSAGE).waitFor({ timeout: STEP_TIMEOUT_MS });
    const assertReadable = async () => {
      const message = page.getByText(THREAD_MESSAGE);
      await message.waitFor({ timeout: STEP_TIMEOUT_MS });
      const visible = await message.evaluate((element) => {
        const banner = document.querySelector(".chat-banner-lane")?.getBoundingClientRect();
        const rect = element.getBoundingClientRect();
        return rect.height > 0 && rect.top >= (banner?.bottom ?? 0) - 1 && rect.top < innerHeight;
      });
      if (!visible)
        throw new Error("The first message is clipped or covered by a provider banner.");
    };
    if (values["capture-workspace"] || values["check-workspace"] || values["measure-tree"]) {
      NodeFS.mkdirSync(artifactsDir, { recursive: true });
      const capture = async (name: string) => {
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        await page.screenshot({
          path: NodePath.join(artifactsDir, name + ".png"),
          animations: "disabled",
          timeout: 10_000,
        });
      };
      step = "checking the light and dark workspace";
      const measure = async (label: string) => {
        if (values["measure-tree"] && platform === "win32") measureProcessTree(label);
        const metrics = await app!.evaluate(({ app }) =>
          app.getAppMetrics().map(({ type, memory }) => ({
            type,
            workingSetKiB: memory.workingSetSize,
            privateKiB: memory.privateBytes,
          })),
        );
        NodeFS.writeFileSync(
          NodePath.join(artifactsDir, "electron-memory-" + label + ".json"),
          JSON.stringify(metrics, null, 2),
        );
        console.log(
          "Electron processes at " + label + ", working set (MiB)",
          Math.round(metrics.reduce((total, row) => total + row.workingSetKiB, 0) / 1024),
        );
      };
      await measure("opened");
      for (const mode of ["dark", "light"]) {
        await page.evaluate((appearance) => {
          localStorage.setItem("t3code:theme", "mt-code");
          localStorage.setItem("t3code:theme-appearance-mode", appearance);
        }, mode);
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.locator(mode === "dark" ? "html.dark" : "html:not(.dark)").waitFor();
        await page.getByText(THREAD_MESSAGE).waitFor({ timeout: STEP_TIMEOUT_MS });
        await capture("chat-" + mode);
      }
      await measure("reload");
      if (values["check-workspace"]) await assertReadable();
      if (values["measure-tree"]) {
        await NodeTimersPromises.setTimeout(8000);
        await measure("idle");
      }
      if (values["check-workspace"]) {
        step = "adding and editing a goal through the packaged server";
        const registry = page.getByRole("dialog", { name: /Goal registry|Реестр целей/ });
        const button = page.getByRole("button", { name: /Goal registry|Реестр целей/ }).first();
        await button.click();
        const goal = "Review the release build";
        await registry.getByRole("textbox").fill(goal);
        await registry.getByRole("textbox").press("Enter");
        await registry.getByText(goal, { exact: true }).waitFor();
        await registry.getByRole("button", { name: /^(Complete |Завершить )/ }).click();
        await registry
          .getByRole("progressbar")
          .and(page.locator('[aria-valuenow="100"]'))
          .waitFor();
        await capture("completed-goal");
        step = "checking the private guidance draft in the assistant panel";
        const assistant = page.getByRole("button", { name: /^(Assistant|Ассистент)$/ });
        const goals = page.getByRole("button", { name: /^(Goals|Цели)$/ });
        const guidance = page.getByRole("textbox", { name: /Guide the agent|Уточнение агенту/ });
        await assistant.click();
        await guidance.fill("Keep as draft");
        await goals.click();
        await registry.getByText(goal, { exact: true }).waitFor();
        await assistant.click();
        if ((await guidance.inputValue()) !== "Keep as draft")
          throw new Error("Guidance draft lost.");
        await capture("assistant");
        await guidance.fill("");
        await goals.click();
        if (values["check-floating-panel"]) {
          step = "opening the goal registry in a separate window";
          const detach = registry.getByRole("button", {
            name: /Open always on top|Открыть поверх окон/,
          });
          const [floating] = await Promise.all([
            app.waitForEvent("window", { timeout: 8000 }),
            detach.click({ timeout: 5000 }),
          ]);
          await floating.getByText(goal, { exact: true }).waitFor({ timeout: 5000 });
          const handle = await app.browserWindow(floating);
          if (!(await handle.evaluate((win) => win.isAlwaysOnTop())))
            throw new Error("Goal panel is not always on top");
          await floating.screenshot({ path: NodePath.join(artifactsDir, "floating-goals.png") });
          await floating.close();
          await registry.getByText(goal, { exact: true }).waitFor({ timeout: 5000 });
          console.log("Floating goal registry opened and docked.");
        }
        await page.reload({ waitUntil: "domcontentloaded" });
        await button.waitFor();
        if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
        await registry.getByText(goal, { exact: true }).waitFor();
        await registry.getByRole("button", { name: /Close window|Закрыть окно/ }).click();
        step = "saving response preferences and skill order";
        await page.evaluate(() => {
          window.location.hash = "/settings/general";
        });
        const profile = page.locator("#agent-personalization");
        const name = profile.getByRole("textbox", { name: /Preferred name|Как к тебе обращаться/ });
        await name.fill("Release check");
        await profile.getByRole("button", { name: /^Save$|^Сохранить$/ }).click();
        await profile.getByText(/Saved for|Сохранено/).waitFor();
        await capture("personalization");
        await page.reload({ waitUntil: "domcontentloaded" });
        await profile.locator('input[value="Release check"]').waitFor();
        await page.evaluate(() => {
          window.location.hash = "/settings/skills";
        });
        const skills = page.locator("#built-in-skills");
        await skills
          .getByRole("button", { name: /Move up · Free models|Выше · Бесплатные модели/ })
          .click();
        await skills.getByRole("button", { name: /^Save$|^Сохранить$/ }).click();
        await skills.getByText(/Saved for|Сохранено/).waitFor();
        await page.reload({ waitUntil: "domcontentloaded" });
        await skills.locator("li").first().getByText("$free-api", { exact: true }).waitFor();
        await capture("skills");
        step = "returning from settings to the existing chat";
        await page.keyboard.press("Escape");
        await assertReadable();
        step = "opening a new chat and restoring the draft after reload";
        await page
          .getByRole("button", { name: /^(New thread|Новый чат)$/ })
          .first()
          .click({ modifiers: ["Shift"] });
        await page.getByText(THREAD_MESSAGE).waitFor({ state: "hidden" });
        const editor = page.getByTestId("composer-editor").filter({ visible: true }).last();
        const draft = "Unsent release check";
        await editor.fill(draft);
        await editor.getByText(draft).waitFor();
        await capture("draft");
        await page.reload({ waitUntil: "domcontentloaded" });
        await editor.getByText(draft).waitFor();
        await thread.click();
        await assertReadable();
        console.log("Workspace persistence checks passed.");
      }
    }
    if (loopback) {
      step = "selecting the test model in the packaged client";
      await page
        .getByRole("button", { name: /^(New thread|Новый чат)$/ })
        .first()
        .click({ modifiers: ["Shift"] });
      await page.getByText(THREAD_MESSAGE).waitFor({ state: "hidden" });
      const picker = page.locator('[data-chat-provider-model-picker="true"]:visible').last();
      await picker.click();
      const menu = page.locator('[data-model-picker-content="true"]:visible');
      await menu.locator("input").first().fill(directModel);
      await menu.getByRole("option").filter({ hasText: directModel }).click({ timeout: 10_000 });
      await picker.filter({ hasText: directModel }).waitFor({ timeout: 5000 });
      if (await menu.isVisible()) await picker.click();
      await menu.waitFor({ state: "hidden", timeout: 5000 });
      const editor = page.getByTestId("composer-editor").filter({ visible: true }).last();
      for (let index = 1; index <= requestCount; index++) {
        step = `sending local message ${index} and waiting for the reply`;
        const sent = marker(question, index);
        await editor.fill(sent);
        await editor.press("Enter");
        await page.getByText(marker(answer, index), { exact: true }).waitFor({ timeout: 20_000 });
        const current = received[index - 1];
        const prompt = current?.messages?.at(-1);
        if (
          received.length !== index ||
          current?.model !== directModel ||
          prompt?.role !== "user" ||
          !prompt.content.includes(sent)
        ) {
          throw new Error(
            "The direct API received a duplicate, a different model or a different prompt.",
          );
        }
      }
      await page.reload({ waitUntil: "domcontentloaded" });
      await page
        .getByText(marker(answer, requestCount), { exact: true })
        .waitFor({ timeout: 15_000 });
      if (received.length !== requestCount) throw new Error("Reload resent a local message.");
      if (measureWorkload) {
        if (workloadSamples.length !== requestCount) throw new Error("Missing in-flight sample.");
        const mean = workloadSamples.reduce((sum, sample) => sum + sample, 0) / requestCount;
        const summary = {
          privateMiB: workloadSamples,
          meanPrivateMiB: mean,
          meanPrivateMB: mean * 1.048576,
        };
        NodeFS.writeFileSync(
          NodePath.join(artifactsDir, "workload.json"),
          JSON.stringify(summary, null, 2),
        );
        console.log("App tree during requests, mean private working set (MiB)", mean.toFixed(1));
      }
      NodeFS.mkdirSync(artifactsDir, { recursive: true });
      await page.screenshot({ path: NodePath.join(artifactsDir, "local-api.png") });
      console.log(
        `Direct API check passed. Request count before and after reload: ${requestCount}.`,
      );
    }
    if (values["check-account-menu"]) {
      step = "opening the account context menu";
      await app.evaluate(({ Menu }) => {
        const accountMenu = Promise.withResolvers<string[]>();
        Reflect.set(Menu, "releaseAccountMenu", accountMenu.promise);
        const popup = Menu.prototype.popup;
        Menu.prototype.popup = function (options) {
          const labels = this.items.map((item) => item.label);
          if (!labels.includes("Настройки аккаунта")) return popup.call(this, options);
          accountMenu.resolve(labels);
          options?.callback?.();
        };
      });
      await page.evaluate(() => {
        window.location.hash = "/settings/providers?instanceId=codex-release-check";
      });
      await page.getByRole("button", { name: "Select Release fixture account" }).click({
        button: "right",
        timeout: STEP_TIMEOUT_MS,
      });
      const actions = await app.evaluate(
        ({ Menu }, timeout) =>
          Promise.race([
            Reflect.get(Menu, "releaseAccountMenu") as Promise<string[]>,
            new Promise<string[]>((resolve) => setTimeout(() => resolve([]), timeout).unref()),
          ]),
        STEP_TIMEOUT_MS,
      );
      if (!actions.includes("Скрыть аккаунт") || !actions.includes("Удалить вход")) {
        throw new Error(`The account menu is missing expected actions: ${actions.join(", ")}`);
      }
      console.log("Desktop account menu check passed.");
    }
  } catch (error) {
    NodeFS.mkdirSync(artifactsDir, { recursive: true });
    await page
      .screenshot({ path: NodePath.join(artifactsDir, "window.png"), timeout: 10_000 })
      .catch(() => {});
    throw error;
  }
  console.log("Desktop launch check passed: the app opened and showed the seeded thread.");
} catch (error) {
  console.error(`Desktop launch check failed while ${step}.`);
  NodeFS.mkdirSync(artifactsDir, { recursive: true });
  console.error(error instanceof Error ? error.message : error);
  const logs = NodePath.join(t3Home, "userdata/logs");
  if (NodeFS.existsSync(logs)) {
    NodeFS.cpSync(logs, NodePath.join(artifactsDir, "logs"), { recursive: true });
    const serverLog = NodePath.join(logs, "server-child.log");
    if (NodeFS.existsSync(serverLog)) {
      console.error("\nLast backend output (server-child.log):");
      console.error(NodeFS.readFileSync(serverLog, "utf8").split("\n").slice(-20).join("\n"));
    }
  }
  process.exitCode = 1;
} finally {
  loopback?.close();
  loopback?.closeAllConnections();
  if (app) {
    // A hung app never finishes closing; kill it so the job does not wait for its timeout.
    // Playwright drops the process handle once the app closes, so read it first.
    const child = app.process();
    const closed = app.close().catch(() => {});
    await Promise.race([closed, NodeTimersPromises.setTimeout(10_000, undefined, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.kill("SIGKILL");
      await Promise.race([exited, NodeTimersPromises.setTimeout(5_000, undefined, { ref: false })]);
    }
  }
  await NodeFS.promises.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
// A closed Windows Electron instance can leave the Playwright transport referenced.
process.exit(process.exitCode ?? 0);
