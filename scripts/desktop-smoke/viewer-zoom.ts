// @effect-diagnostics nodeBuiltinImport:off -- Operates only on the smoke harness's disposable database copy.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";
import type { ElectronApplication, Page } from "playwright-core";

export function addZoomFixture(database: string) {
  const name = "zoom-check.png";
  const id = "launch-check-thread-1185cf5c-59f9-4428-8219-52944717cc67";
  const dir = NodePath.join(NodePath.dirname(database), "attachments");
  const source = NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "../../apps/web/public/icon-192x192.png"),
  );
  NodeFS.mkdirSync(dir, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(dir, id + ".png"), source, { flag: "wx" });
  const attachment = { id, name, type: "image", mimeType: "image/png", sizeBytes: source.length };
  const db = new NodeSqlite.DatabaseSync(database);
  try {
    // The timeline uses turn items. Migrations can also replay the original
    // events, so the seed must agree in both projections and the journal.
    const images = JSON.stringify([attachment]);
    for (const [table, expected] of [
      ["orchestration_v2_projection_messages", 1],
      ["orchestration_v2_projection_turn_items", 1],
      ["orchestration_events", 2],
    ] as const) {
      const change = db
        .prepare(`UPDATE ${table} SET payload_json =
        json_set(payload_json, '$.attachments', json(?))
        WHERE json_extract(payload_json,'$.id') IN ('launch-check-user','migration:v1:turn-item:launch-check-user')
        AND json_array_length(payload_json,'$.attachments')=0`)
        .run(images);
      if (change.changes !== expected) throw new Error("Missing zoom fixture in " + table);
    }
  } finally {
    db.close();
  }
}

export async function checkViewerZoom(app: ElectronApplication, page: Page) {
  const host = await app.browserWindow(page);
  const level = () => host.evaluate((win) => win.webContents.getZoomLevel());
  const base = await level();
  // Chromium protocol keyboard presses reach the page but bypass native
  // menu accelerators. Invoke the installed menu item for the shell path.
  const nativeZoom = (shortcut: string) =>
    app.evaluate(({ Menu }, accelerator) => {
      const items = Menu.getApplicationMenu()?.items.flatMap((item) => item.submenu?.items ?? []);
      const item = items?.find((entry) => entry.accelerator === accelerator);
      if (!item || !item.enabled) throw new Error("Missing zoom shortcut " + accelerator);
      Reflect.apply(item.click, item, []);
    }, shortcut);
  const waitLevel = async (changed: boolean) => {
    for (let i = 0; i < 60; i++) {
      if (Math.abs((await level()) - base) > 0.01 === changed) return;
      await NodeTimersPromises.setTimeout(50);
    }
    throw new Error(
      "Unexpected workspace zoom " + JSON.stringify({ changed, base, level: await level() }),
    );
  };
  try {
    const image = page.locator("[data-content-zoom] img").first();
    await page
      .getByRole("button", { name: /zoom-check\.png/ })
      .first()
      .click({ timeout: 8000 });
    await image.waitFor({ timeout: 8000 });
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLImageElement>("[data-content-zoom] img")?.naturalWidth === 192,
      null,
      { timeout: 6000 },
    );
    await image.hover();
    const before = await image.evaluate((img) => img.getBoundingClientRect().width);
    await page.keyboard.press("ControlOrMeta+Equal");
    await page.waitForFunction(
      (initial) =>
        (document.querySelector("[data-content-zoom] img")?.getBoundingClientRect().width ?? 0) >
        initial * 1.1,
      before,
      { timeout: 4000 },
    );
    if (Math.abs((await level()) - base) > 0.01)
      throw new Error("Zooming the image also resized Quazar Agents.");
    await nativeZoom("CmdOrCtrl+0");
    await page.waitForFunction(
      (initial) =>
        Math.abs(
          (document.querySelector("[data-content-zoom] img")?.getBoundingClientRect().width ?? 0) -
            initial,
        ) < 1,
      before,
      { timeout: 4000 },
    );
    await page.keyboard.press("Escape");
    await image.waitFor({ state: "hidden", timeout: 4000 });
    await page.mouse.move(55, 86);
    await nativeZoom("CmdOrCtrl+=");
    await waitLevel(true);
    await nativeZoom("CmdOrCtrl+0");
    await waitLevel(false);
  } finally {
    await host.dispose();
  }
}
