import JSZip from "jszip";
import { expect, it } from "vite-plus/test";
import { verifyMtApk } from "./verify-mt-apk.ts";

const release = {
  name: "Quazar Agents",
  scheme: "mtcode",
  version: "0.2.0",
  android: { package: "dev.toicy.mtcode" },
  updates: { enabled: false },
  extra: {
    appVariant: "production",
    branding: { distroId: "munim", productName: "Quazar Agents", scheme: "mtcode" },
  },
};

function apk(config: unknown, emulator = true, bundle = "test") {
  const zip = new JSZip();
  zip.file("AndroidManifest.xml", "test");
  zip.file("assets/app.config", JSON.stringify(config));
  zip.file("assets/index.android.bundle", bundle);
  zip.file("lib/arm64-v8a/libreactnative.so", "test");
  if (emulator) zip.file("lib/x86_64/libreactnative.so", "test");
  return zip.generateAsync({ type: "uint8array" });
}

it("checks the packaged Expo identity even when the native name is correct", async () => {
  await expect(verifyMtApk(await apk(release), release.version)).resolves.toBeUndefined();
  for (const stale of [
    { name: "T3 Code" },
    { scheme: "t3code" },
    { version: "2.3.0" },
    { android: { package: "com.t3tools.t3code" } },
    { updates: { enabled: true } },
    { updates: { enabled: false, url: "https://updates.example.test" } },
    { extra: { ...release.extra, appVariant: "preview" } },
    { extra: { ...release.extra, branding: { ...release.extra.branding, scheme: "t3code" } } },
  ]) {
    await expect(
      verifyMtApk(await apk({ ...release, ...stale }), release.version),
    ).rejects.toThrow();
  }
});

it("requires the Android emulator runtime alongside ARM64", async () => {
  await expect(verifyMtApk(await apk(release, false), release.version)).rejects.toThrow("x86_64");
});

it("rejects an empty JavaScript bundle even when the file is listed", async () => {
  await expect(verifyMtApk(await apk(release, true, ""), release.version)).rejects.toThrow(
    "index.android.bundle",
  );
});
