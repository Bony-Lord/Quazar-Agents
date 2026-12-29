import {
  QAGENTS_PROFILE_ARCHIVE_LIMIT,
  QuazarProfileArchive,
  ProviderDriverKind,
  ProviderInstanceConfig,
  ProviderInstanceId,
  ServerSettingsPatch,
  type ProviderInstanceMutation,
  type ServerSettings,
} from "@t3tools/contracts";
import { normalizeSkillPreferences, orderedBuiltInSkills } from "@t3tools/shared/builtInSkills";
import * as Schema from "effect/Schema";

const isArchive = Schema.is(QuazarProfileArchive);
const drivers = new Set<string>([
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
]);
const skillNames = new Set<string>(orderedBuiltInSkills(undefined).map(({ name }) => name));
const encoder = new TextEncoder();
const maxText = 256 * 1024;
const labelOk = (value: string) =>
  value.length <= 96 &&
  !/[\p{Cc}\p{Cf}\\/]|(?:sk-|gh[pousr]_|github_pat_|bearer |api[_-]?key\s*[:=]|token\s*[:=])|[A-Za-z0-9_=-]{36}/iu.test(
    value,
  );
const validId = (id: string) =>
  !Object.hasOwn(Object.prototype, id) && !/^sk-|^github_pat_|^gh[pousr]_/iu.test(id);
const validFileName = (name: string) =>
  name.length <= 120 &&
  /^[\p{L}\p{N}][\p{L}\p{N} _.-]*\.(?:txt|md|json|csv|log)$/iu.test(name) &&
  !/(?:^|[. _-])(?:auth|secret|secrets|credentials|token|key|passwords)(?:[. _-]|$)/iu.test(name);

const profileSchema = Schema.Struct({
  version: Schema.Literal(1),
  accounts: Schema.Array(
    Schema.Struct({
      id: ProviderInstanceId,
      driver: ProviderDriverKind,
      displayName: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(96))),
      accountTier: ProviderInstanceConfig.fields.accountTier,
      usagePolicy: ProviderInstanceConfig.fields.usagePolicy,
    }),
  ).check(Schema.isMaxLength(256)),
  preferences: Schema.optionalKey(
    Schema.Struct({
      agentWorkModes: ServerSettingsPatch.fields.agentWorkModes,
      agentSkillPreferences: ServerSettingsPatch.fields.agentSkillPreferences,
    }),
  ),
  note: Schema.String.check(Schema.isMaxLength(16_384)),
  file: Schema.optionalKey(
    Schema.Struct({ name: Schema.String, text: Schema.String.check(Schema.isMaxLength(maxText)) }),
  ),
});
export type TransferProfile = typeof profileSchema.Type;
type Settings = Pick<
  ServerSettings,
  "providerInstances" | "agentWorkModes" | "agentSkillPreferences"
>;
const decode = Schema.decodeUnknownSync(profileSchema, { onExcessProperty: "error" });
function checkFile(file: NonNullable<TransferProfile["file"]>) {
  if (
    !validFileName(file.name) ||
    file.text.includes("\0") ||
    encoder.encode(file.text).length > maxText
  )
    throw new Error("file");
  return file;
}
export async function fileForProfile(file: File) {
  if (file.size > maxText || !validFileName(file.name)) throw new Error("file");
  return checkFile({
    name: file.name,
    text: new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()),
  });
}
export function checkProfile(raw: unknown): TransferProfile {
  let data: TransferProfile;
  try {
    data = decode(raw);
  } catch {
    throw new Error("archive");
  }
  if (data.file) checkFile(data.file);
  const seen = new Set<string>();
  for (const a of data.accounts) {
    if (
      !drivers.has(a.driver) ||
      !validId(a.id) ||
      seen.has(a.id) ||
      (a.displayName !== undefined && (!a.displayName.trim() || !labelOk(a.displayName)))
    )
      throw new Error("account");
    seen.add(a.id);
  }
  return data;
}

function exportableAccount(id: string, entry: ProviderInstanceConfig) {
  return !entry.hidden && !entry.expiresAt && drivers.has(entry.driver) && validId(id);
}

export function omittedAccountLabelCount(settings: Settings) {
  return Object.entries(settings.providerInstances).filter(
    ([id, entry]) =>
      exportableAccount(id, entry) && entry.displayName && !labelOk(entry.displayName),
  ).length;
}

export function exportProfile(
  settings: Settings,
  selection: {
    accounts: boolean;
    preferences: boolean;
    note: string;
    file?: TransferProfile["file"];
  },
): TransferProfile {
  const { agentSkillPreferences: saved, agentWorkModes } = settings;
  const skills = saved && normalizeSkillPreferences(saved);
  const accounts = selection.accounts
    ? Object.entries(settings.providerInstances).flatMap(([id, entry]) => {
        if (!exportableAccount(id, entry)) return [];
        const { driver, displayName, accountTier, usagePolicy } = entry;
        return [
          {
            id,
            driver,
            ...(displayName && labelOk(displayName) ? { displayName } : {}),
            ...(accountTier ? { accountTier } : {}),
            ...(usagePolicy ? { usagePolicy } : {}),
          },
        ];
      })
    : [];
  const known = (name: string) => skillNames.has(name);
  return checkProfile({
    version: 1,
    accounts,
    note: selection.note,
    ...(selection.file ? { file: selection.file } : {}),
    ...(selection.preferences
      ? {
          preferences: {
            ...(agentWorkModes ? { agentWorkModes } : {}),
            ...(skills
              ? {
                  agentSkillPreferences: {
                    order: skills.order.filter(known),
                    disabled: skills.disabled.filter(known),
                  },
                }
              : {}),
          },
        }
      : {}),
  });
}

export function planProfile(data: TransferProfile, settings: Settings) {
  const skipped: string[] = [];
  const changes: ProviderInstanceMutation[] = [];
  for (const { id, driver, displayName, accountTier, usagePolicy } of data.accounts) {
    const current = settings.providerInstances[id];
    if (current && (current.driver !== driver || current.hidden || current.expiresAt)) {
      skipped.push(id);
      continue;
    }
    const label = displayName ? { displayName } : {};
    if (current) {
      // A local account retains its billing class, permissions, limits and login.
      if (displayName && current.displayName !== displayName)
        changes.push({ operation: "upsert", instanceId: id, instance: { ...current, ...label } });
    } else {
      changes.push({
        operation: "create",
        instanceId: id,
        instance: {
          driver,
          enabled: false,
          ...label,
          ...(accountTier ? { accountTier } : {}),
          ...(usagePolicy ? { usagePolicy } : {}),
        },
      });
    }
  }
  const { agentSkillPreferences: saved, ...otherPreferences } = data.preferences ?? {};
  const agentSkillPreferences = saved && normalizeSkillPreferences(saved);
  // Keep the entire local order and disabled list together. A foreign skill
  // list must never accidentally re-enable a locally disabled skill.
  const unknownSkills = agentSkillPreferences
    ? new Set(
        [...agentSkillPreferences.order, ...agentSkillPreferences.disabled].filter(
          (name) => !skillNames.has(name),
        ),
      ).size
    : 0;
  const patch: ServerSettingsPatch = {
    ...otherPreferences,
    ...(agentSkillPreferences && !unknownSkills ? { agentSkillPreferences } : {}),
  };
  return { skipped, changes, patch, unknownSkills };
}

// Authenticated data is part of the v1 file format, independent of the display name.
const legacyContext = encoder.encode(["MT", "Code", "profile", "v1"].join(" "));
const context = encoder.encode("Quazar Agents profile v1");
function toBase64(bytes: Uint8Array) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
function fromBase64(encoded: string) {
  const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  if (toBase64(bytes) !== encoded) throw new Error("archive");
  return bytes;
}
async function archiveKey(passphrase: string, salt: Uint8Array<ArrayBuffer>) {
  if (passphrase.trim().length < 12 || passphrase.length > 1024) throw new Error("passphrase");
  const base = await crypto.subtle.importKey("raw", encoder.encode(passphrase), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", iterations: 600_000, salt },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
export async function encryptProfile(profile: TransferProfile, passphrase: string) {
  const plaintext = encoder.encode(JSON.stringify(checkProfile(profile)));
  if (plaintext.length > 480_000) throw new Error("size");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await archiveKey(passphrase, salt);
  const bytes = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: context },
    key,
    plaintext,
  );
  return ["qagents1", toBase64(salt), toBase64(iv), toBase64(new Uint8Array(bytes))].join(".");
}
export async function decryptProfile(archive: string, passphrase: string) {
  if (archive.length > QAGENTS_PROFILE_ARCHIVE_LIMIT || !isArchive(archive))
    throw new Error("archive");
  const [version, salt, iv, cipher] = archive.split(".");
  if (!salt || !iv || !cipher) throw new Error("archive");
  const key = await archiveKey(passphrase, fromBase64(salt));
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: fromBase64(iv),
      additionalData: version === "mt1" ? legacyContext : context,
    },
    key,
    fromBase64(cipher),
  );
  return checkProfile(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext)));
}
