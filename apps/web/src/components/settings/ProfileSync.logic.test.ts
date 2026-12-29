import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerSettings,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import {
  exportProfile,
  planProfile,
  encryptProfile,
  decryptProfile,
  checkProfile,
  fileForProfile,
  omittedAccountLabelCount,
} from "./ProfileSync.logic";

const driver = ProviderDriverKind.make("codex");
const account = ProviderInstanceId.make("codex_work");
const settings: ServerSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  agentWorkModes: ["economy"],
  agentSkillPreferences: {
    order: ["free-api", "agent-work", "not-local"],
    disabled: ["skill-vetter"],
  },
  agentPersonalization: {
    name: "private",
    instructions: "token-private",
    detail: "brief",
    language: "ru",
  },
  providerInstances: {
    [account]: {
      driver,
      displayName: "Работа",
      accountTier: "subscription",
      usagePolicy: { sessionMaxUsedPercent: 85 },
      routingRole: "assistant",
      enabled: true,
      config: { token: "private", commandPath: "private" },
      environment: [],
    },
    [ProviderInstanceId.make("tmp")]: {
      driver,
      expiresAt: "2099-01-01T00:00:00.000Z",
      displayName: "private",
    },
    [ProviderInstanceId.make("hidden")]: { driver, hidden: true, displayName: "private" },
    [ProviderInstanceId.make("apiKey")]: {
      driver,
      displayName: "sk-secretsecretsecretsecretsecretsecretsecretsecretsecret",
    },
  },
};
const make = () =>
  exportProfile(settings, { accounts: true, preferences: true, note: "Начать с теста №2" });
it.each([
  "codex",
  "claudeAgent",
  "cursor",
  "grok",
  "kiro",
  "muse",
  "opencode",
  "pi",
  "acpRegistry",
  "antigravity",
  "fx",
  "devin",
])("keeps a hidden %s account private in both directions", (name) => {
  const instance = { driver: ProviderDriverKind.make(name), displayName: "Work", enabled: true };
  const profile = (hidden: boolean) => ({
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: { [account]: { ...instance, hidden } },
  });
  const choice = { accounts: true, preferences: false, note: "" };
  expect(exportProfile(profile(true), choice).accounts).toEqual([]);
  const visible = exportProfile(profile(false), choice);
  expect(visible.accounts).toEqual([{ id: account, driver: instance.driver, displayName: "Work" }]);
  expect(planProfile(visible, profile(true))).toMatchObject({ skipped: [account], changes: [] });
  expect(planProfile(visible, DEFAULT_SERVER_SETTINGS).changes).toEqual([
    { operation: "create", instanceId: account, instance: { ...instance, enabled: false } },
  ]);
});

it("exports an allowlist without auth data, free-form instructions, hidden sessions, secret-like labels or unknown skills", () => {
  const data = make();
  expect(data.accounts).toHaveLength(2);
  expect(data.accounts[0]).toEqual({
    id: account,
    driver,
    displayName: "Работа",
    accountTier: "subscription",
    usagePolicy: { sessionMaxUsedPercent: 85 },
  });
  expect(data.preferences?.agentSkillPreferences?.order).toEqual(["free-api", "agent-work"]);
  expect(JSON.stringify(data)).not.toMatch(
    /private|secret|environment|commandPath|enabled|routingRole/u,
  );
  const note = exportProfile(settings, {
    accounts: false,
    preferences: false,
    note: "context only",
  });
  expect(note.accounts).toEqual([]);
  expect(note.preferences).toBeUndefined();
});
it("adds disabled account placeholders and preserves local credentials, restrictions, pricing and incompatible instances", () => {
  const data = make();
  const fresh = planProfile(data, DEFAULT_SERVER_SETTINGS);
  expect(fresh.changes[0]).toMatchObject({
    operation: "create",
    instanceId: account,
    instance: { enabled: false },
  });
  const local: ServerSettings = {
    ...settings,
    providerInstances: {
      [account]: {
        driver,
        config: { key: "kept" },
        displayName: "old",
        usagePolicy: { sessionMaxUsedPercent: 70 },
        accountTier: "paid-api",
        enabled: false,
      },
      [ProviderInstanceId.make("apiKey")]: { driver: ProviderDriverKind.make("claudeAgent") },
    },
  };
  const plan = planProfile(data, local);
  expect(plan.changes).toHaveLength(1);
  expect(plan.changes[0]).toMatchObject({
    instance: {
      config: { key: "kept" },
      enabled: false,
      displayName: "Работа",
      usagePolicy: { sessionMaxUsedPercent: 70 },
      accountTier: "paid-api",
    },
  });
  expect(plan.skipped).toEqual(["apiKey"]);
  expect(plan.patch.agentWorkModes).toEqual(["economy"]);
  expect(plan.patch).not.toHaveProperty("providerInstances");
});
it("rejects untrusted executable fields, duplicate profiles, dangerous names, oversized attachments, malformed paths and new versions", () => {
  const data = make();
  for (const entry of [
    { config: { command: "boom" } },
    { id: "constructor" },
    { id: "../.ssh" },
    { enabled: true },
    { driver: "unsupported" },
    { usagePolicy: { weeklyMaxUsedPercent: -1 } },
  ]) {
    expect(() =>
      checkProfile({ ...data, accounts: [{ ...data.accounts[0], ...entry }] }),
    ).toThrow();
  }
  expect(() => checkProfile({ ...data, accounts: [...data.accounts, ...data.accounts] })).toThrow();
  expect(() => checkProfile({ ...data, preferences: { projectSettingsOverrides: {} } })).toThrow();
  expect(() => checkProfile({ ...data, version: 2 })).toThrow();
  expect(() => checkProfile({ ...data, file: { name: "../../test.md", text: "text" } })).toThrow();
  expect(() =>
    checkProfile({ ...data, file: { name: "test.txt", text: "ж".repeat(140000) } }),
  ).toThrow();
});
it("round-trips an opt-in context and file with independent salts and refuses wrong passwords and modified ciphertext", async () => {
  const data = checkProfile({
    ...make(),
    file: await fileForProfile(new File(["# Перенос"], "chat.md")),
  });
  const pass = "Достаточно длинный пароль получателя";
  const encrypted = await encryptProfile(data, pass);
  expect(encrypted).toMatch(/^qagents1\./);
  await expect(decryptProfile(encrypted.replace(/^qagents1/, "mt1"), pass)).rejects.toThrow();
  expect(encrypted).not.toContain("chat.md");
  expect(await encryptProfile(data, pass)).not.toEqual(encrypted);
  expect(await decryptProfile(encrypted, pass)).toEqual(data);
  await expect(decryptProfile(encrypted, pass + "!")).rejects.toThrow();
  const end = encrypted.slice(-9);
  await expect(
    decryptProfile(encrypted.slice(0, -9) + (end[0] === "A" ? "B" : "A") + end.slice(1), pass),
  ).rejects.toThrow();
  await expect(encryptProfile(data, "short")).rejects.toThrow();
  await expect(fileForProfile(new File(["\0"], "bad.txt"))).rejects.toThrow();
  await expect(fileForProfile(new File(["test"], "credentials.env"))).rejects.toThrow();
});

it("preserves order and disabled skills across a product rename", () => {
  const legacy = { order: ["mt-guide", "free-api", "qagents-guide"], disabled: ["mt-guide"] };
  const current = { order: ["qagents-guide", "free-api"], disabled: ["qagents-guide"] };
  const loaded = checkProfile({ ...make(), preferences: { agentSkillPreferences: legacy } });
  const plan = planProfile(loaded, DEFAULT_SERVER_SETTINGS);
  expect(plan.unknownSkills).toBe(0);
  expect(plan.patch.agentSkillPreferences).toEqual(current);
  const exported = exportProfile(
    { ...settings, agentSkillPreferences: legacy },
    {
      accounts: false,
      preferences: true,
      note: "",
    },
  );
  expect(exported.preferences?.agentSkillPreferences).toEqual(current);
});

it("counts suppressed labels only for accounts eligible for transfer", () => {
  expect(omittedAccountLabelCount(settings)).toBe(1);
  expect(omittedAccountLabelCount(DEFAULT_SERVER_SETTINGS)).toBe(0);
});

it("retains local skill policy for an unfamiliar list while allowing the rest of the profile", async () => {
  const data = checkProfile({
    ...make(),
    preferences: {
      agentWorkModes: ["persistent"],
      agentSkillPreferences: { order: ["free-api", "future-skill"], disabled: ["future-skill"] },
    },
  });
  const pass = "An archive from a future build";
  const loaded = await decryptProfile(await encryptProfile(data, pass), pass);
  const plan = planProfile(loaded, DEFAULT_SERVER_SETTINGS);
  expect(plan.unknownSkills).toBe(1);
  expect(plan.patch).toEqual({ agentWorkModes: ["persistent"] });
  expect(plan.changes).toHaveLength(2);
  expect(loaded.note).toBe(data.note);
  expect(loaded.preferences?.agentSkillPreferences).toEqual(
    data.preferences?.agentSkillPreferences,
  );
});
