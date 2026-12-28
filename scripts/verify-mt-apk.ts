// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- Standalone release check for a local APK.
import * as Schema from "effect/Schema";
import JSZip from "jszip";
import * as NodeFSP from "node:fs/promises";

// Gradle can package the right AndroidManifest.xml with a stale Expo config.
// Check what Expo will read on the phone, after bundling and signing.
const readIdentity = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.Literal("Quazar Agents"),
      scheme: Schema.Literal("mtcode"),
      version: Schema.String,
      android: Schema.Struct({ package: Schema.Literal("dev.toicy.mtcode") }),
      updates: Schema.Struct({
        enabled: Schema.Literal(false),
        url: Schema.optional(Schema.Never),
      }),
      extra: Schema.Struct({
        appVariant: Schema.Literal("production"),
        branding: Schema.Struct({
          distroId: Schema.Literal("munim"),
          productName: Schema.Literal("Quazar Agents"),
          scheme: Schema.Literal("mtcode"),
        }),
      }),
    }),
  ),
);

export async function verifyMtApk(bytes: Uint8Array, version: string) {
  const zip = await JSZip.loadAsync(bytes);
  const config = zip.file("assets/app.config");
  if (!config) throw new Error("Missing Expo app.config");
  const identity = readIdentity(await config.async("text"));
  if (identity.version !== version) throw new Error("Unexpected Expo version");
  for (const name of [
    "AndroidManifest.xml",
    "assets/index.android.bundle",
    "lib/arm64-v8a/libreactnative.so",
    "lib/x86_64/libreactnative.so",
  ]) {
    const entry = zip.file(name);
    if (!entry || !(await entry.async("uint8array")).length) {
      throw new Error("Missing or empty " + name);
    }
  }
}

if (import.meta.main) {
  const [, , file, version] = process.argv;
  if (!file || !version) throw new Error("Usage: node scripts/verify-mt-apk.ts APK VERSION");
  await verifyMtApk(await NodeFSP.readFile(file), version);
  console.log("Verified Quazar Agents", version, "Expo configuration and Android runtime files.");
}
