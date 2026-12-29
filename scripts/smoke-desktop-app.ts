// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off -- The menu timeout runs inside Electron.
// Launches a packaged desktop app against a seeded T3 home, opens a thread, and checks its
// messages render. Release jobs run it so a build whose backend or bundle cannot start fails
// before it is published.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as NodeChildProcess from "node:child_process";
import { addZoomFixture, checkViewerZoom } from "./desktop-smoke/viewer-zoom.ts";
import { checkWindowGuide } from "./desktop-smoke/window-guide.ts";
import { checkNativeMenu } from "./desktop-smoke/context-menu.ts";
import { checkEmbeddedWebChat } from "./desktop-smoke/web-chat.ts";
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

// Playwright exposes the window handle without Electron's main-process types in this package.
type ArchiveDownload = {
  setSavePath(path: string): void;
  once(event: "done", listener: (event: unknown, state: string) => void): void;
};

const { values } = NodeUtil.parseArgs({
  options: {
    executable: { type: "string" },
    // An unpackaged app directory for a plain Electron executable, as PR CI runs it.
    app: { type: "string" },
    "fixture-db": { type: "string", default: FIXTURE_DB },
    "artifacts-dir": { type: "string" },
    "check-account-menu": { type: "boolean" },
    "check-computer-use": { type: "boolean" },
    "check-window-guide": { type: "boolean" },
    // Explicit local-only check. Requires an installed vision model, never downloads one.
    "check-ollama-hints": { type: "boolean" },
    "check-viewer-zoom": { type: "boolean" },
    "check-team": { type: "boolean" },
    "check-catalog": { type: "boolean" },
    "check-nebula": { type: "boolean" },
    russian: { type: "boolean" },
    "check-direct-chat": { type: "boolean" },
    "check-embedded-web": { type: "boolean" },
    "check-qagents-assistant": { type: "boolean" },
    "check-rendering": { type: "boolean" },
    "check-profile-transfer": { type: "boolean" },
    "capture-workspace": { type: "boolean" },
    "check-floating-panel": { type: "boolean" },
    "measure-tree": { type: "boolean" },
    "measure-interactions": { type: "boolean" },
    "profile-interactions": { type: "boolean" },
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
      !/^(?:CODEX_|MTCODE_|QAGENTS_|T3CODE_(?:THREAD_|CLI_PATH|DESKTOP_HOST_SCOPE)|ELECTRON_RUN_AS_NODE)/i.test(
        key,
      ),
  ),
);
NodeFS.mkdirSync(NodePath.join(home, "codex"), { recursive: true });
NodeFS.mkdirSync(NodePath.join(t3Home, "userdata"), { recursive: true });
const database = NodePath.join(t3Home, "userdata/statev2.sqlite");
NodeFS.copyFileSync(values["fixture-db"], database);
if (values["check-viewer-zoom"]) addZoomFixture(database);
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
const answer = "Quazar Agents loopback reply verified";
const measureWorkload =
  values["measure-tree"] && platform === "win32" && values["check-direct-chat"];
const requestCount = measureWorkload ? 3 : 1;
if (values["check-team"] && !values["check-direct-chat"])
  throw new Error("Team checks require a loopback provider.");
if (values["check-qagents-assistant"] && !values["check-direct-chat"])
  throw new Error("Quazar Agents setup checks require a loopback provider.");
const setupCard =
  '\n\n```qagents-settings\n{"changes":{"wordWrap":false},"open":"appearance"}\n```';
const expectedTotal = values["check-direct-chat"]
  ? requestCount + (values["check-team"] ? 2 : 0)
  : 0;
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
          if (measureWorkload && received.length <= requestCount) {
            workloadSamples.push(measureProcessTree(`request-${received.length}`));
          }
          response.writeHead(200, { "Content-Type": "application/json" });
          response.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: "assistant",
                    content:
                      marker(answer, received.length) +
                      (values["check-qagents-assistant"] && received.length === 1 ? setupCard : ""),
                  },
                },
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
        ...(values["check-catalog"]
          ? {
              "codex-archived-check": {
                driver: "codex",
                hidden: true,
                enabled: false,
                displayName: "Archived fixture",
                config: { isolatedLogin: true },
              },
            }
          : {}),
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
      QAGENTS_IMPORT_ALL_HISTORY: "0",
      ...(values["measure-interactions"] && process.env.QAGENTS_MEMORY_MODE === "default"
        ? { QAGENTS_MEMORY_MODE: "default" }
        : {}),
      T3CODE_DESKTOP_ISOLATED_LAUNCH: "true",
      QAGENTS_CHROME_EXTENSION_AUTOINSTALL: "0",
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
    const chatRoute = await page.evaluate(() => window.location.hash);
    const returnToChat = async () => {
      await page.evaluate((hash) => {
        window.location.hash = hash;
      }, chatRoute);
      await page.waitForFunction(() => !window.location.hash.includes("settings"), null, {
        timeout: STEP_TIMEOUT_MS,
      });
      await page.getByText(THREAD_MESSAGE).waitFor({ timeout: STEP_TIMEOUT_MS });
    };
    if (values.russian) {
      step = "switching the packaged client to Russian";
      await page.evaluate(() => {
        window.location.hash = "/settings/general";
      });
      await page
        .getByLabel(/^(Language|Язык)$/)
        .first()
        .click({ timeout: 10_000 });
      await page.getByRole("option", { name: /^Русский$/i }).click({ timeout: 6000 });
      await page.locator('html[lang^="ru"]').waitFor({ timeout: 10000 });
      await returnToChat();
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.locator('html[lang^="ru"]').waitFor({ timeout: 10000 });
      await page.getByText(THREAD_MESSAGE).waitFor();
      console.log("Russian language saved across reload.");
    }
    if (values["check-embedded-web"]) {
      step = "opening the bundled Web AI editor on a local fixture";
      await checkEmbeddedWebChat(app, page, home);
      console.log("Bundled Web AI editor opened and closed inside the app.");
    }
    if (values["check-account-menu"]) {
      step = "checking native menus on the seed thread and its response";
      const russian = await page.evaluate(() => document.documentElement.lang.startsWith("ru"));
      await checkNativeMenu(
        app,
        thread,
        russian
          ? [
              "Переименовать чат",
              "Отметить выполненным",
              "Отметить как непрочитанное",
              "Копировать ссылку на чат",
              "Архивировать чат",
              "Ещё",
            ]
          : [
              "Rename thread",
              "Mark as done",
              "Mark unread",
              "Copy thread link",
              "Archive thread",
              "More actions",
            ],
        STEP_TIMEOUT_MS,
      );
      await checkNativeMenu(
        app,
        page.getByText(THREAD_MESSAGE),
        russian
          ? ["Копировать сообщение", "Копировать как цитату", "Ответить на сообщение"]
          : ["Copy message", "Copy as quote", "Reply to this response"],
        STEP_TIMEOUT_MS,
      );
      console.log("Thread and message context menus passed.");
    }
    if (values["check-viewer-zoom"]) {
      step = "checking native pointer zoom for a test image and the surrounding workspace";
      await checkViewerZoom(app, page);
      console.log("Image and app zoom both followed the pointer and reset independently.");
    }
    if (values["measure-interactions"]) {
      step = "measuring frame gaps during panel movement and thread switching";
      const graphics = await app.evaluate(({ app }) => {
        const status = app.getGPUFeatureStatus();
        return { compositing: status.gpu_compositing, rasterization: status.rasterization };
      });
      const other = page.locator("li[data-thread-item]", { hasText: "Second thread" });
      const trigger = page.locator('[data-work-part="trigger"]');
      const handle = page.locator('[data-work-part="move"]');
      await trigger.click();
      await handle.waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const box = await handle.boundingBox();
      if (!box) throw new Error("Missing panel handle");
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      const samples = [];
      for (const phase of ["drag", "switch"]) {
        await page.evaluate(() => {
          const gaps: number[] = [];
          let previous: number | undefined;
          let frame: number;
          const record = (now: number) => {
            if (previous !== undefined) gaps.push(now - previous);
            previous = now;
            frame = requestAnimationFrame(record);
          };
          frame = requestAnimationFrame(record);
          Reflect.set(window, "finishInteractionSample", () => {
            cancelAnimationFrame(frame);
            return gaps;
          });
        });
        if (phase === "drag") {
          await page.mouse.move(x, y);
          await page.mouse.down();
          for (let n = 0; n < 3; n++) {
            await page.mouse.move(x - 220, y + 100, { steps: 35 });
            await page.mouse.move(x, y, { steps: 35 });
          }
          await page.mouse.up();
        } else {
          const profiler = values["profile-interactions"]
            ? await page.context().newCDPSession(page)
            : null;
          if (profiler) {
            await profiler.send("Profiler.enable");
            await profiler.send("Profiler.setSamplingInterval", { interval: 250 });
            await profiler.send("Profiler.start");
          }
          for (let n = 0; n < 6; n++) {
            await other.click();
            await page.getByText(THREAD_MESSAGE).waitFor({ state: "hidden" });
            await thread.click();
            await page.getByText(THREAD_MESSAGE).waitFor();
          }
          if (profiler) {
            const { profile } = await profiler.send("Profiler.stop");
            await profiler.detach();
            NodeFS.mkdirSync(artifactsDir, { recursive: true });
            NodeFS.writeFileSync(
              NodePath.join(artifactsDir, "switch.cpuprofile"),
              JSON.stringify(profile),
            );
          }
        }
        const gaps = await page.evaluate(() => {
          const collect = Reflect.get(window, "finishInteractionSample") as () => number[];
          Reflect.deleteProperty(window, "finishInteractionSample");
          return collect();
        });
        if (!gaps.length) throw new Error("No frame samples for " + phase);
        const sorted = gaps.toSorted((a, b) => a - b);
        const sample = {
          phase,
          frames: gaps.length,
          p95Ms: Number(sorted[Math.ceil(sorted.length * 0.95) - 1]!.toFixed(1)),
          maxMs: Number(sorted.at(-1)!.toFixed(1)),
          gapsOver50Ms: gaps.filter((gap) => gap > 50).length,
        };
        console.log("Frame sample", JSON.stringify({ ...graphics, ...sample }));
        samples.push({ ...sample, gaps });
      }
      NodeFS.mkdirSync(artifactsDir, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(artifactsDir, "interactions.json"),
        JSON.stringify({ graphics, samples }),
      );
      await trigger.click();
    }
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
    if (
      values["capture-workspace"] ||
      values["check-workspace"] ||
      values["measure-tree"] ||
      values["check-nebula"]
    ) {
      NodeFS.mkdirSync(artifactsDir, { recursive: true });
      const capture = async (name: string) => {
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        await page.screenshot({
          path: NodePath.join(artifactsDir, name + ".png"),
          // Don't cancel and replay CSS animations in the motion test. Playwright
          // can restart the fallback layers after WebGL has hidden them.
          animations: values["check-nebula"] ? "allow" : "disabled",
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
      const modes = values["check-nebula"]
        ? ["nebula", "system", "dark", "light"]
        : ["nebula", "dark", "light"];
      for (const mode of modes) {
        if (values["check-nebula"]) {
          step = "selecting appearance mode " + mode + " via the settings tiles";
          await page.evaluate(() => {
            window.location.hash = "/settings/appearance";
          });
          const label =
            mode === "nebula"
              ? /^(Use space mode|Космос)$/
              : mode === "system"
                ? /^(Follow the system appearance|Как в системе)$/
                : mode === "dark"
                  ? /^(Use dark mode|Тёмная)$/
                  : /^(Use light mode|Светлая)$/;
          const original = await page.evaluate(() => [
            localStorage.getItem("t3code:theme"),
            localStorage.getItem("t3code:theme-halves:v1"),
          ]);
          await page.getByRole("button", { name: label }).click({ timeout: 8000 });
          await page.getByRole("button", { name: label, pressed: true }).waitFor();
          if (mode === "nebula") await capture("appearance-space");
          const after = await page.evaluate(() => [
            localStorage.getItem("t3code:theme"),
            localStorage.getItem("t3code:theme-halves:v1"),
          ]);
          if (JSON.stringify(original) !== JSON.stringify(after))
            throw new Error("Appearance mode replaced the stored palettes.");
          await returnToChat();
        } else {
          await page.evaluate((variant) => {
            localStorage.setItem("t3code:theme", "qagents");
            localStorage.setItem(
              "t3code:theme-appearance-mode",
              variant === "nebula" ? "space" : variant,
            );
          }, mode);
        }
        await page.reload({ waitUntil: "domcontentloaded" });
        await page
          .locator(
            mode === "nebula"
              ? 'html.dark[data-theme-id="qagents-nebula"]'
              : mode === "system"
                ? 'html[data-theme-id="qagents"]'
                : mode === "dark"
                  ? 'html.dark[data-theme-id="qagents"]'
                  : 'html:not(.dark)[data-theme-id="qagents"]',
          )
          .waitFor();
        await page.getByText(THREAD_MESSAGE).waitFor({ timeout: STEP_TIMEOUT_MS });
        await capture("chat-" + mode);
        if (values["check-nebula"]) {
          step = "checking Nebula isolation and accessibility in " + mode;
          const sky = page.locator("[data-nebula]").first();
          const newChat = page.locator("[data-app-sidebar] [data-new-thread]");
          const title = newChat.locator("[data-new-thread-title]");
          const themed = mode === "nebula";
          if ((await title.isVisible()) !== themed)
            throw new Error("Space navigation visibility does not match the selected mode.");
          if (themed) {
            const aligned = await newChat.evaluate((el) => {
              const search = document
                .querySelector("[data-thread-search]")
                ?.getBoundingClientRect();
              const rect = el.getBoundingClientRect();
              return (
                search &&
                rect.top >= search.bottom &&
                rect.width >= search.width &&
                el.scrollWidth <= el.clientWidth + 1
              );
            });
            if (!aligned)
              throw new Error("Space toolbar overlaps the search field or clips its label.");
          }
          if (mode !== "nebula") {
            if (await sky.isVisible()) throw new Error("Nebula leaked into another theme.");
            continue;
          }
          await sky.waitFor({ timeout: 6000 });
          const moving = () =>
            sky.evaluate((element) =>
              element
                .getAnimations({ subtree: true })
                .map((a) => (a as CSSAnimation).animationName),
            );
          const pointer = await sky.evaluate((element) => getComputedStyle(element).pointerEvents);
          if (pointer !== "none") throw new Error("Star field intercepts clicks.");
          await page.emulateMedia({ reducedMotion: "no-preference" });
          const live = sky.locator("canvas");
          await live.waitFor({ timeout: 5000 }).catch(() => undefined);
          const renderer = await sky.getAttribute("data-rendering");
          console.log("Space renderer", renderer ?? "CSS fallback");
          const names = await moving();
          if (
            !(
              renderer
                ? ["qagents-meteor", "qagents-twinkle"]
                : ["qagents-orbit", "qagents-meteor", "qagents-twinkle", "qagents-space-drift"]
            ).every((name) => names.includes(name))
          )
            throw new Error("Nebula effects missing: " + names.join(","));
          const bounds = await sky.boundingBox();
          if (!bounds || bounds.width < 200 || bounds.height < 200)
            throw new Error("No usable scene area.");
          const clip = {
            x: Math.floor(bounds.x + bounds.width * 0.72),
            y: Math.floor(bounds.y + bounds.height * 0.24),
            width: Math.floor(bounds.width * 0.18),
            height: Math.floor(bounds.height * 0.18),
          };
          const frame = await page.screenshot({ clip });
          await NodeTimersPromises.setTimeout(900);
          if (frame.equals(await page.screenshot({ clip })))
            throw new Error("Planet region is static.");
          await capture("chat-nebula-banner");
          const dismiss = page
            .locator(".chat-banner-lane")
            .getByRole("button", { name: /Dismiss .*|Скрыть уведомление/ })
            .first();
          if (await dismiss.isVisible()) {
            await dismiss.click({ timeout: 5000 });
            await dismiss.waitFor({ state: "hidden", timeout: 5000 });
          }
          await capture("chat-nebula");
          step = "searching for the Space appearance in the localized command palette";
          await page.keyboard.press("ControlOrMeta+k");
          const commands = page.locator('[data-slot="command-dialog-popup"]');
          const query = commands.getByPlaceholder(
            values.russian
              ? /Поиск команд, проектов и чатов/
              : /Search commands, projects, and threads/,
          );
          await query.waitFor({ timeout: 5000 });
          await commands
            .getByText(values.russian ? "Новый чат" : "New thread", { exact: true })
            .first()
            .waitFor({ timeout: 5000 });
          await capture("space-commands");
          await query.fill(values.russian ? "Космос" : "Space");
          await commands
            .getByRole("option", {
              name: values.russian
                ? /Сменить режим оформления.*Космос/
                : /Change appearance.*Space/,
            })
            .first()
            .waitFor({ timeout: 5000 });
          await page.keyboard.press("Escape");
          await commands.waitFor({ state: "hidden", timeout: 5000 });
          step = "checking reduced motion in Space";
          await page.emulateMedia({ reducedMotion: "reduce" });
          await live.waitFor({ state: "hidden", timeout: 3000 });
          // The media change, canvas cleanup and CSS animation cancellation can
          // reach the compositor on different frames.
          await page
            .waitForFunction(
              () => {
                const scene = document.querySelector("[data-nebula]");
                return (
                  window.matchMedia("(prefers-reduced-motion: reduce)").matches &&
                  scene &&
                  !scene.hasAttribute("data-rendering") &&
                  !scene.getAnimations({ subtree: true }).length
                );
              },
              null,
              { timeout: 3000 },
            )
            .catch(async () => {
              throw new Error(
                "Motion continued despite reduced motion: " + JSON.stringify(await moving()),
              );
            });
          await page.emulateMedia({ reducedMotion: "no-preference" });
          await page
            .getByRole("button", { name: /^(New thread|Новый чат|Новый тред)$/ })
            .first()
            .click({ modifiers: ["Shift"] });
          await page.locator('[data-sky="draft"]').waitFor({ timeout: 8000 });
          if (renderer) await live.waitFor({ timeout: 7000 });
          const welcome = page.locator("[data-space-welcome]");
          await welcome
            .getByRole("heading", {
              name: values.russian ? "Над чем поработаем?" : "What should we work on?",
            })
            .waitFor({ timeout: 5000 });
          await welcome.locator("[data-draft-project-trigger]").waitFor({ timeout: 5000 });
          await page.getByTestId("composer-editor").filter({ visible: true }).last().waitFor();
          await capture("nebula-new");
          const fits = await page
            .locator("[data-chat-composer-overlay][data-space-ambient]")
            .evaluate((root) => {
              const box = root.getBoundingClientRect();
              const top = root.querySelector("h1")?.getBoundingClientRect();
              const input = root
                .querySelector("[data-slot=composer-host]")
                ?.getBoundingClientRect();
              return (
                !!top &&
                !!input &&
                top.top >= box.top &&
                top.bottom < input.top &&
                input.bottom <= box.bottom &&
                input.left >= box.left &&
                input.right <= box.right
              );
            });
          if (!fits)
            throw new Error("New chat heading and editor do not fit in the Space workspace.");
          await thread.click();
          await page.getByText(THREAD_MESSAGE).waitFor();
          await page.evaluate(() => {
            window.location.hash = "/settings/appearance";
          });
          const sceneOption = (value: string) =>
            page.locator(`[data-space-scene-settings] label:has(input[value="${value}"])`);
          const palette = (value: string) =>
            page.locator(`[data-space-preset-settings] label:has(input[value="${value}"])`);
          for (const [style, value] of ["orbit", "tide", "copper", "veil"].entries()) {
            await palette(value).click({ timeout: 8000 });
            await sky
              .and(page.locator(`[data-scene="${style}"]`))
              .waitFor({ state: "attached", timeout: 6000 });
          }
          await sceneOption("still").click({ timeout: 8000 });
          await page.locator('[data-nebula="still"]').waitFor({ state: "attached", timeout: 8000 });
          await live.waitFor({ state: "hidden", timeout: 3000 });
          if ((await moving()).length) throw new Error("Still sky is animated.");
          if ((await sky.locator("[data-world]:visible").count()) < 2)
            throw new Error("Still mode lost its planet composition.");
          await page.reload({ waitUntil: "domcontentloaded" });
          await sceneOption("still")
            .locator("input:checked")
            .waitFor({ state: "attached", timeout: 8000 });
          await palette("veil")
            .locator("input:checked")
            .waitFor({ state: "attached", timeout: 6000 });
          await palette("auto").click();
          await sceneOption("off").click();
          await returnToChat();
          await sky.waitFor({ state: "hidden", timeout: 5000 });
          await page
            .locator('html.dark[data-theme-id="qagents-nebula"]')
            .waitFor({ state: "attached" });
          await page.getByText(THREAD_MESSAGE).waitFor({ timeout: 5000 });
          await page.evaluate(() => {
            window.location.hash = "/settings/appearance";
          });
          await sceneOption("cinematic").click();
          await returnToChat();
          await sky.waitFor({ timeout: 5000 });
          await page.emulateMedia({ reducedMotion: null });
          console.log(
            "Nebula checks passed for chat, draft, motion, theme isolation and saved settings.",
          );
        }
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
        await page.locator("li[data-thread-item]", { hasText: "Second thread" }).click();
        await page.getByText(THREAD_MESSAGE).waitFor({ state: "hidden" });
        await guidance.waitFor({ state: "hidden" });
        await thread.click();
        await page
          .getByRole("region", { name: /^(Conversation|Беседа|Диалог)$/ })
          .getByText(THREAD_MESSAGE)
          .waitFor();
        await guidance.waitFor();
        if ((await guidance.inputValue()) !== "Keep as draft")
          throw new Error("Changing threads lost the private guidance draft.");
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
        step = "checking skill selection for a lead and a helper";
        await skills.getByText(/Preview skill selection|Проверить подбор навыков/).click();
        const sample = skills.getByRole("textbox", { name: /Sample request|Пример запроса/ });
        await sample.fill("Find free models, бесплатный ИИ $context-mode $agent-work");
        const selected = (name: RegExp) =>
          skills
            .getByRole("group", { name })
            .locator("[data-skill]")
            .evaluateAll((chips) => chips.map((chip) => chip.getAttribute("data-skill")).join(","));
        await skills.locator('[data-skill="free-api"]').first().waitFor();
        if (
          (await selected(/Main agent|Основной агент/)) !== "agent-work,context-mode,free-api" ||
          (await selected(/Helper|Помощник/)) !== "context-mode"
        )
          throw new Error("The agent and helper did not get the expected skills.");
        await capture("skills");
        await sample.fill("");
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
      // Creating a fresh thread can leave the composer permissions popover open in
      // the packaged client. Close transient overlays before opening the model picker
      // so a portal from the permissions menu cannot intercept the click.
      await page.keyboard.press("Escape");
      const permissionsPopover = page.locator(
        '[data-composer-permissions-trigger="true"][aria-expanded="true"]:visible',
      );
      await permissionsPopover.waitFor({ state: "hidden", timeout: 5000 }).catch(() => undefined);
      const picker = page.locator('[data-chat-provider-model-picker="true"]:visible').last();
      await picker.click();
      const menu = page.locator('[data-model-picker-content="true"]:visible');
      await menu.locator("input").first().fill(directModel);
      await menu.getByRole("option").filter({ hasText: directModel }).click({ timeout: 10_000 });
      await picker.filter({ hasText: directModel }).waitFor({ timeout: 5000 });
      if (await menu.isVisible()) await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden", timeout: 5000 });
      const editor = page.getByTestId("composer-editor").filter({ visible: true }).last();
      const selectAssistant = async (enabled: boolean) => {
        step = "switching Quazar Assistant " + (enabled ? "on" : "off");
        await page
          .getByRole("button", { name: /^(Work modes|Режимы работы)$/ })
          .last()
          .click();
        const option = page
          .getByRole("button", { name: /^Quazar Assistant/ })
          .filter({ visible: true })
          .last();
        await option.waitFor({ timeout: 5000 });
        const initial = (await option.getAttribute("aria-pressed")) === "true";
        if (initial === enabled) throw new Error("Unexpected initial setup mode.");
        await option.click();
        await page
          .locator('button[aria-pressed="' + String(enabled) + '"]:enabled')
          .filter({ hasText: "Quazar Assistant" })
          .last()
          .waitFor({ timeout: 6000 });
        await page.keyboard.press("Escape");
        await option.waitFor({ state: "hidden", timeout: 5000 });
      };
      if (values["check-qagents-assistant"]) await selectAssistant(true);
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
      if (values["check-qagents-assistant"]) {
        step = "checking the settings proposal and undo after reloading the packaged app";
        const prompt = received[0]?.messages?.map((message) => message.content).join("\n") ?? "";
        if (
          !prompt.includes("Quazar Agents settings at turn start") ||
          !prompt.includes("qagents-settings")
        )
          throw new Error("The selected setup mode did not reach the provider.");
        const card = page.locator("[data-qagents-settings]").last();
        const apply = card.getByRole("button", { name: /^(Apply|Применить)$/ });
        await apply.waitFor({ timeout: 8000 });
        await card.scrollIntoViewIfNeeded();
        await page.screenshot({ path: NodePath.join(artifactsDir, "qagents-assistant.png") });
        await apply.click();
        await card
          .getByRole("button", { name: /^(Undo change|Отменить изменение)$/ })
          .click({ timeout: 6000 });
        await apply.waitFor({ timeout: 6000 });
        await selectAssistant(false);
        await card.waitFor({ state: "hidden", timeout: 6000 });
        if (received.length !== requestCount)
          throw new Error("An assistant setting sent a new message.");
        console.log(
          "Quazar Assistant verified with preview, explicit save, undo and mode isolation.",
        );
      }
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
    if (values["check-team"]) {
      step = "starting two independent peers on the loopback account";
      await page
        .getByRole("button", { name: /Goal registry|Реестр целей/ })
        .first()
        .click();
      await page.getByRole("button", { name: /^(Team|Команда)$/ }).click();
      const team = page.getByRole("region", { name: /^(Agent team|Команда агентов)$/ });
      const tasks = ["Review package PEERQA_A", "Check release notes PEERQA_B"];
      await team.getByRole("textbox").nth(0).fill(tasks[0]!);
      await team.getByRole("textbox").nth(1).fill(tasks[0]!);
      const launch = team.getByRole("button", { name: /Start chats|Запустить чаты/ });
      if (await launch.isEnabled()) throw new Error("The team accepted identical work.");
      await team.getByRole("textbox").nth(1).fill(tasks[1]!);
      await launch.click();
      await team
        .getByRole("button")
        .filter({ hasText: /Completed|Готово/ })
        .nth(1)
        .waitFor({ timeout: 25_000 });
      const prompts = received
        .slice(requestCount)
        .map((item) => item.messages?.at(-1)?.content ?? "");
      if (
        received.length !== expectedTotal ||
        received.some((item) => item.model !== directModel) ||
        tasks.some((task) => prompts.filter((text) => text.includes(task)).length !== 1) ||
        prompts.some(
          (text) =>
            text.includes(question) ||
            !text.includes("t3_thread_send") ||
            tasks.every((task) => text.includes(task)),
        )
      )
        throw new Error("Peers received duplicate tasks, leaked context or the wrong model.");
      await page.screenshot({ path: NodePath.join(artifactsDir, "peer-team.png") });
      console.log(
        "Independent peer chats passed with distinct assignments, isolated prompts and the selected local model.",
      );
    }
    if (values["check-catalog"]) {
      step = "comparing a custom API model and a public benchmark in the packaged client";
      await page.evaluate(() => {
        window.location.hash = "/settings/providers";
      });
      const summary = page.locator("summary").filter({ hasText: /Compare models|Сравнить модели/ });
      await summary.click();
      const comparison = summary.locator("..");
      const first = comparison.getByRole("combobox").first();
      await first.fill(directModel + " · Local release API");
      await comparison
        .getByText(/No data|Нет данных/)
        .first()
        .waitFor();
      await comparison
        .getByText(/Terminal-Bench · /)
        .first()
        .waitFor();
      await comparison
        .getByText(/Artificial Analysis · /)
        .first()
        .waitFor();
      await summary.scrollIntoViewIfNeeded();
      await page.screenshot({ path: NodePath.join(artifactsDir, "comparison.png") });
      step = "restoring a hidden test sign-in without re-enabling or replacing it";
      const archive = page.getByRole("button", {
        name: values.russian ? "Скрытые аккаунты (1)" : "Hidden accounts (1)",
        exact: true,
      });
      await page
        .getByRole("heading", {
          name: values.russian ? "Провайдеры" : "Providers",
          exact: true,
        })
        .first()
        .waitFor({ timeout: STEP_TIMEOUT_MS });
      await page
        .getByText(values.russian ? "Полный доступ" : "Full access", {
          exact: true,
        })
        .first()
        .waitFor({ timeout: STEP_TIMEOUT_MS });
      await archive.click({ timeout: STEP_TIMEOUT_MS });
      const restore = page.getByRole("button", {
        name: values.russian ? "Вернуть Archived fixture" : "Restore Archived fixture",
        exact: true,
      });
      await restore.scrollIntoViewIfNeeded();
      await page.screenshot({ path: NodePath.join(artifactsDir, "hidden-accounts.png") });
      await restore.click();
      await archive.waitFor({ state: "hidden", timeout: STEP_TIMEOUT_MS });
      const saved = JSON.parse(
        NodeFS.readFileSync(NodePath.join(t3Home, "userdata/settings.json"), "utf8"),
      ).providerInstances;
      const restored = saved["codex-archived-check"];
      if (
        !restored ||
        restored.enabled !== false ||
        restored.hidden ||
        restored.displayName !== "Archived fixture" ||
        !saved["codex-release-check"] ||
        !saved["gateway-local-test"]
      ) {
        throw new Error(
          "Restoring a hidden sign-in changed other settings or enabled a disabled login.",
        );
      }
      console.log("The hidden account list restored exactly the disabled fixture login.");
      if (received.length !== expectedTotal)
        throw new Error("Opening comparison triggered a model request.");
      console.log("Model comparison and custom model lookup passed without a live model request.");
    }
    const checkGuide = values["check-window-guide"] || values["check-ollama-hints"];
    if (values["check-computer-use"] || checkGuide) {
      step = "checking Computer Use status and pause in a disposable profile";
      const userData = await app.evaluate(({ app }) => app.getPath("userData"));
      const relative = NodePath.relative(home, userData);
      if (relative.startsWith("..") || NodePath.isAbsolute(relative) || !relative)
        throw new Error("Computer Use checks need an isolated desktop profile.");
      const marker = NodePath.join(userData, "computer-use.paused");
      const quietMarker = NodePath.join(userData, "computer-use.quiet");
      if (NodeFS.existsSync(marker) || NodeFS.existsSync(quietMarker))
        throw new Error("Unexpected existing computer input restriction.");
      const openControl = async () => {
        await page.evaluate(() => {
          window.location.hash = "/settings/computer-use";
        });
        await page.locator("[data-computer-control]").waitFor({ timeout: STEP_TIMEOUT_MS });
      };
      await openControl();
      const toggle = page.getByRole("switch", {
        name: values.russian ? "Разрешить управление ПК" : "Enable Computer Use",
        exact: true,
      });
      const enabled = await toggle.isChecked();
      if (!enabled) await toggle.click();
      const ready = page.locator(
        '[data-computer-control="ready"], [data-computer-control="permission"]',
      );
      await ready.waitFor({ timeout: STEP_TIMEOUT_MS });
      await ready
        .getByRole("button", { name: values.russian ? "Пауза ввода" : "Pause input" })
        .click();
      const held = page.locator('[data-computer-control="paused"]');
      await held.waitFor({ timeout: STEP_TIMEOUT_MS });
      if (!NodeFS.existsSync(marker)) throw new Error("Pause did not persist.");
      await page.reload({ waitUntil: "domcontentloaded" });
      await openControl();
      await held.waitFor({ timeout: STEP_TIMEOUT_MS });
      await held.scrollIntoViewIfNeeded();
      await page.screenshot({ path: NodePath.join(artifactsDir, "computer-use.png") });
      if (values["check-workspace"]) {
        const window = await app.browserWindow(page);
        const bounds = await window.evaluate((w) => w.getBounds());
        try {
          await window.evaluate((w) => w.setSize(800, 640));
          await held.scrollIntoViewIfNeeded();
          const fits = await held.evaluate((el) => {
            const button = el.querySelector("button");
            if (!button) return false;
            const rect = button.getBoundingClientRect();
            const parent = el.getBoundingClientRect();
            return (
              rect.width > 0 &&
              rect.left >= parent.left &&
              rect.right <= parent.right + 1 &&
              rect.right <= innerWidth &&
              el.scrollWidth <= el.clientWidth + 1
            );
          });
          if (!fits) throw new Error("Computer control clips the resume action at compact width.");
          await page.screenshot({ path: NodePath.join(artifactsDir, "computer-use-compact.png") });
        } finally {
          await window.evaluate((w, rect) => w.setBounds(rect), bounds);
          await window.dispose();
        }
      }
      const heading = page
        .locator('header nav li[aria-current="page"]')
        .filter({ visible: true })
        .last();
      const expectedTitle = values.russian ? "Управление ПК" : "Computer Use";
      if ((await heading.innerText({ timeout: 5000 })).trim() !== expectedTitle)
        throw new Error("Computer control breadcrumb language differs from the sidebar.");
      await held
        .getByRole("button", { name: values.russian ? "Возобновить ввод" : "Resume input" })
        .click();
      await ready.waitFor({ timeout: STEP_TIMEOUT_MS });
      if (NodeFS.existsSync(marker)) throw new Error("Resume left the pause marker in place.");
      step = "checking Do Not Disturb, persistence and restoration";
      const quietSwitch = page.getByRole("switch", {
        name: values.russian ? "Не беспокоить" : "Do Not Disturb",
        exact: true,
      });
      if (await quietSwitch.isChecked()) throw new Error("Unexpected Do Not Disturb on first use.");
      await quietSwitch.click();
      const quiet = page.locator('[data-computer-control="quiet"]');
      await quiet.waitFor({ timeout: STEP_TIMEOUT_MS });
      if (!NodeFS.existsSync(quietMarker) || NodeFS.existsSync(marker))
        throw new Error("Do Not Disturb and Pause are not independent.");
      await page.reload({ waitUntil: "domcontentloaded" });
      await openControl();
      await quiet.waitFor({ timeout: STEP_TIMEOUT_MS });
      if (!(await quietSwitch.isChecked())) throw new Error("Do Not Disturb lost on reload.");
      await quiet.scrollIntoViewIfNeeded();
      await page.screenshot({ path: NodePath.join(artifactsDir, "computer-use-quiet.png") });
      await quietSwitch.click();
      await ready.waitFor({ timeout: STEP_TIMEOUT_MS });
      if (NodeFS.existsSync(quietMarker) || NodeFS.existsSync(marker))
        throw new Error("Disabling Do Not Disturb left an input restriction.");
      if (checkGuide) {
        step = "checking synthetic window sharing and stopping live tracks";
        await returnToChat();
        const before = received.length;
        const delays = await checkWindowGuide(
          app,
          page,
          NodePath.join(artifactsDir, "window-guide.png"),
          values["check-ollama-hints"] ?? false,
        );
        console.log("Generated window change to highlight (ms):", delays.highlights.join(", "));
        if (delays.hints.length)
          console.log(
            "Generated window change to local Ollama hint (ms):",
            delays.hints.join(", "),
          );
        if (received.length !== before)
          throw new Error("Local preview made a chat provider request.");
        await openControl();
        await ready.waitFor({ timeout: STEP_TIMEOUT_MS });
      }
      if (!enabled) {
        await toggle.click();
        await page.locator('[data-computer-control="off"]').waitFor({ timeout: STEP_TIMEOUT_MS });
      }
      await returnToChat();
      console.log(
        "Computer Use pause, Do Not Disturb, reload and restoration passed without controlling the host.",
      );
    }
    if (values["check-profile-transfer"]) {
      step = "selecting a saved conversation for profile transfer";
      await page.evaluate(() => {
        window.location.hash = "/settings/general";
      });
      const section = page.locator("#profile-sync");
      const machine = section.locator("details").first();
      await machine.locator("summary").click();
      await machine
        .getByRole("button", { name: /Choose a chat from Quazar Agents|Выбрать переписку/ })
        .click();
      await machine.getByRole("searchbox").fill(THREAD_TITLE);
      const chat = machine.getByRole("combobox", { name: /Conversation|Диалог/ });
      await chat
        .getByRole("option", { name: new RegExp(THREAD_TITLE) })
        .waitFor({ state: "attached" });
      await chat.selectOption({ index: 1 });
      await machine
        .getByRole("button", { name: /Review before transfer|Просмотреть перед переносом/ })
        .click();
      const review = machine.getByRole("textbox", { name: /Review and remove|Проверь и убери/ });
      if (!(await review.inputValue()).includes(THREAD_MESSAGE))
        throw new Error("The history preview is missing the selected conversation.");
      const edited = "Reviewed Quazar Agents history: " + THREAD_MESSAGE;
      await review.fill(edited);
      await machine.getByRole("button", { name: /Append to context|Добавить к контексту/ }).click();
      step = "saving the reviewed history to a local archive";
      const passphrase = "Local release fixture only";
      const password = machine.locator('input[type="password"]');
      await password.fill(passphrase);
      const archive = NodePath.join(home, "transfer.qagents");
      // Electron handles downloads in the window's session, outside Playwright's page.
      // Set the destination before the OS can show a dialog or use the real Downloads folder.
      const shell = await app.browserWindow(page);
      const download = await shell.evaluateHandle((win, target) => {
        const done = Promise.withResolvers<string>();
        win.webContents.session.once("will-download", (_event: unknown, item: ArchiveDownload) => {
          item.setSavePath(target);
          item.once("done", (_event, state) => done.resolve(state));
        });
        return { result: done.promise };
      }, archive);
      await machine
        .getByRole("button", { name: /Download encrypted archive|Скачать зашифрованный архив/ })
        .click();
      const result = await download.evaluate(({ result }) =>
        Promise.race([
          result,
          new Promise<string>((resolve) => setTimeout(() => resolve("timeout"), 15_000).unref()),
        ]),
      );
      if (result !== "completed") throw new Error(`Profile archive download: ${result}`);
      if (NodeFS.readFileSync(archive, "utf8").includes(THREAD_MESSAGE))
        throw new Error("The archive contains unencrypted chat text.");
      step = "reopening the profile archive after reloading the client";
      await page.reload({ waitUntil: "domcontentloaded" });
      await machine.locator("summary").click();
      await password.fill(passphrase);
      await machine.locator('input[accept*=".qagents"]').setInputFiles(archive);
      await machine.getByText(edited, { exact: true }).waitFor({ timeout: 15_000 });
      if (received.length !== expectedTotal)
        throw new Error("Opening the profile archive sent a chat request.");
      console.log(
        "Profile transfer passed. Reviewed chat history survived a local archive round trip.",
      );
    }
    if (values["check-account-menu"]) {
      step = "opening the account context menu";
      await page.evaluate(() => {
        window.location.hash = "/settings/providers?instanceId=codex-release-check";
      });
      const russian = await page.evaluate(() => document.documentElement.lang.startsWith("ru"));
      await checkNativeMenu(
        app,
        page.getByRole("button", { name: /^(Select|Выбрать|Выберите) Release fixture account$/ }),
        russian
          ? ["Настройки аккаунта", "Скрыть аккаунт", "Удалить вход"]
          : ["Account settings", "Hide account", "Remove sign-in"],
        STEP_TIMEOUT_MS,
      );
      console.log("Desktop account menu check passed.");
    }
    if (values["check-rendering"]) {
      step = "checking WebAssembly and WebGL 2 after the chat workload";
      const graphics = await page.evaluate(async () => {
        // A self-contained WebAssembly module exporting answer() = 42.
        const { instance } = await WebAssembly.instantiate(
          new Uint8Array([
            0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127, 3, 2, 1, 0, 7, 10, 1, 6, 97, 110,
            115, 119, 101, 114, 0, 0, 10, 6, 1, 4, 0, 65, 42, 11,
          ]),
        );
        const answer = instance.exports.answer;
        if (typeof answer !== "function" || answer() !== 42) throw new Error("WebAssembly failed");
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const gl = canvas.getContext("webgl2");
        if (!gl) throw new Error("WebGL 2 unavailable");
        const pixel = new Uint8Array(4);
        gl.clearColor(0, 1, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        if (pixel.join() !== "0,255,0,255") throw new Error("WebGL 2 readback failed");
        gl.getExtension("WEBGL_lose_context")?.loseContext();
        return "WebAssembly execution and WebGL 2 readback passed.";
      });
      console.log(graphics);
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
