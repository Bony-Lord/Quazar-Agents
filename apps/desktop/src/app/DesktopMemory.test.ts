import { assert, describe, it } from "@effect/vitest";
import { configureDesktopMemory, desktopMemoryFlags } from "./DesktopMemory.ts";

function switches(
  platform: NodeJS.Platform,
  mode?: string,
  existing: string[] = [],
  packaged = true,
) {
  const added = new Map<string, string | undefined>();
  configureDesktopMemory(
    {
      hasSwitch: (name) => existing.includes(name),
      appendSwitch: (name, value) => {
        added.set(name, value);
      },
    },
    packaged,
    platform,
    mode,
  );
  return added;
}

describe("desktop memory", () => {
  it("leaves Windows GPU compositing and V8 scheduling alone on normal launches", () => {
    for (const mode of [undefined, "default", "accelerated", "unknown"]) {
      assert.deepEqual([...switches("win32", mode)], []);
      assert.deepEqual(desktopMemoryFlags(true, "win32", mode), []);
    }
  });

  it("keeps memory saving opt-in without disabling GPU rendering", () => {
    const args = switches("win32", "compact");
    const flags = desktopMemoryFlags(true, "win32", "compact");
    assert.include(flags, "--memory-saver-mode");
    assert.equal(args.get("js-flags"), flags.join(" "));
    assert.notInclude(flags, "--lite-mode");
    assert.deepEqual([...args.keys()], ["js-flags"]);
  });

  it("keeps development, standard, accelerated and explicit command line overrides", () => {
    assert.equal(switches("win32", undefined, [], false).size, 0);
    assert.equal(switches("win32", "default").size, 0);
    assert.deepEqual(desktopMemoryFlags(true, "win32", "default"), []);
    assert.equal(switches("win32", "compact", ["js-flags"]).size, 0);
    assert.equal(switches("win32", "compact", [], false).size, 0);
    assert.deepEqual([...switches("linux")], [["js-flags", "--optimize-for-size"]]);
    assert.deepEqual([...switches("darwin")], [["js-flags", "--optimize-for-size"]]);
  });
});
