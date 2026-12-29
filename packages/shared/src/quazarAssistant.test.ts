import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  ServerSettingsPatch,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import {
  AGENT_WORK_PROFILES,
  resolveAgentWorkModes,
  workProfileInstructions,
} from "./agentWorkProfiles.ts";
import {
  assistantToggles,
  assistantProductMap,
  assistantPages,
  assistantSnapshot,
  matchesAssistantPatch,
  quazarAssistantInstructions,
  parseAssistantSuggestion,
} from "./quazarAssistant.ts";

const decodePatch = Schema.decodeSync(ServerSettingsPatch);

describe("Quazar Assistant", () => {
  it("adds a bounded route and source map for the requested controls without copying input", () => {
    const guide = quazarAssistantInstructions(
      DEFAULT_SERVER_SETTINGS,
      "win32",
      false,
      "где лимиты API и режим без сна? private-request",
    );
    expect(guide).toContain("ProviderSettingsPanel.tsx");
    expect(guide).toContain("KeepAwake.ts");
    expect(guide).not.toContain("private-request");
    expect(assistantProductMap("добавить сайт и разметку")).toContain("WebChatControls.tsx");
    expect(assistantProductMap("hello")).toBe("");
    expect(assistantProductMap("api web sleep agent zoom goal").length).toBeLessThan(1600);
  });
  it("is opt-in and may be combined with every project work mode", () => {
    const all = AGENT_WORK_PROFILES.map(({ id }) => id);
    const patch = decodePatch({ agentWorkModes: all });
    expect(resolveAgentWorkModes({ agentWorkModes: patch.agentWorkModes ?? [] })).toEqual(all);
    expect(workProfileInstructions([], false)).not.toContain("setup assistant");
    const restored = decodePatch({ agentWorkModes: ["mt-assistant", "persistent"] });
    expect(restored.agentWorkModes).toEqual(["qagents-assistant", "persistent"]);
    const prompt = workProfileInstructions(restored.agentWorkModes ?? [], false);
    expect(prompt).toContain("setup assistant");
    expect(prompt).toContain('<qagents_work_profile name="qagents-assistant,persistent">');
    expect(prompt).not.toMatch(/\bmt[-_]|\bMT\b/i);
    expect(
      resolveAgentWorkModes(
        { ...patch, projectSettingsOverrides: { test: { agentWorkModes: [] } } },
        "test",
      ),
    ).toEqual([]);
  });
  it("includes only fixed app facts and suggests only available client controls", () => {
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      custom: "Private",
      sourceControlWritingStyle: {
        ...DEFAULT_SERVER_SETTINGS.sourceControlWritingStyle,
        customInstructions: "Private",
      },
    };
    const guide = quazarAssistantInstructions(settings, "linux", true);
    expect(guide).not.toContain("Private");
    expect(guide).toContain("qagents-settings");
    expect(guide).toContain('"host":"linux"');
    expect(guide).toContain('"modeScope":"project"');
    for (const name of [...Object.keys(assistantPages), ...Object.keys(assistantToggles)])
      expect(guide).toContain(name);
    expect(new TextEncoder().encode(guide).length).toBeLessThan(2000);
  });
  it("accepts a reversible typed proposal with or without a page", () => {
    const changes = { subagentSoundsEnabled: true, followUpBehavior: "queue" as const };
    expect(parseAssistantSuggestion(JSON.stringify({ changes, open: "voice" }))).toEqual({
      changes,
      open: "voice",
    });
    expect(parseAssistantSuggestion('{"open":"computer-use"}')).toEqual({
      changes: {},
      open: "computer-use",
    });
    const old = assistantSnapshot(DEFAULT_CLIENT_SETTINGS, changes);
    expect(matchesAssistantPatch({ ...DEFAULT_CLIENT_SETTINGS, ...changes }, old)).toBe(false);
    expect(matchesAssistantPatch({ ...DEFAULT_CLIENT_SETTINGS, ...changes, ...old }, old)).toBe(
      true,
    );
    for (const key of Object.keys(assistantToggles))
      expect(parseAssistantSuggestion(JSON.stringify({ changes: { [key]: true } }))).not.toBeNull();
  });
  it("describes Quazar Agents as the target app without granting an unbounded bypass", () => {
    const guide = quazarAssistantInstructions(
      {
        ...DEFAULT_SERVER_SETTINGS,
        desktopControl: { ...DEFAULT_SERVER_SETTINGS.desktopControl, enabled: true },
      },
      "windows",
      false,
    );
    expect(guide).toContain("Do not refuse only because entering Quazar Agents is needed");
    expect(guide).toContain("Never bypass OS permissions");
    expect(guide).toContain("computer-use");
  });
  it.each([
    "[]",
    "null",
    "{}",
    '{"changes":null}',
    '{"open":"__proto__"}',
    '{"open":"https://example.com"}',
    '{"open":"../secrets"}',
    '{"changes":{"constructor":true}}',
    '{"changes":{"__proto__":true}}',
    '{"changes":{"subagentSoundsEnabled":"false"}}',
    '{"changes":{"followUpBehavior":"ask"}}',
    '{"changes":{"wordWrap":true,"desktopControl":true}}',
    '{"changes":{"wordWrap":true},"run":"anything"}',
    '{"changes":{"wordWrap":true,"tabsEnabled":false,"subagentSoundsEnabled":true,"fontSmoothing":true,"showSkillsInSlashMenu":true,"filePreviewOnDemand":true}}',
    '{"open":"voice"}' + " ".repeat(1024),
  ])("rejects malformed or out-of-scope proposal %#", (code) =>
    expect(parseAssistantSuggestion(code)).toBeNull(),
  );
});
