import { expect, it } from "vite-plus/test";
import { freeWebProfile } from "./webChatProfiles";

it("reuses the first free site slot even when profiles were returned out of order", async () => {
  const profiles = ["web-ai-3", "web-ai", "web-ai-2"];
  const list = async (id: string) => ({
    changed: false,
    occupied: id === "web-ai-2" ? ["gemini"] : ["chatgpt"],
  });
  expect(await freeWebProfile(profiles, "chatgpt", list)).toBe("web-ai-2");
  expect(await freeWebProfile(profiles, "gemini", list)).toBe("web-ai");
});

it("reuses gaps in numbering while respecting hidden profiles and legacy IDs", async () => {
  const list = async () => ({ changed: false, occupied: ["glm"] });
  expect(await freeWebProfile(["web-ai", "web-ai-3"], "glm", list)).toBe("web-ai-2");
  expect(await freeWebProfile(["web-ai", "web-ai-3"], "glm", list, ["web-ai-2"])).toBe("web-ai-4");
  const legacy = "web-ai-12345678-9abc-4def-8123-456789012345";
  expect(await freeWebProfile([legacy], "gemini", list)).toBe(legacy);
  await expect(
    freeWebProfile([legacy], "glm", async () => ({ changed: false, error: "busy" })),
  ).rejects.toThrow("busy");
});

it("skips a custom site's occupied origin even when the start path differs", async () => {
  const list = async () => ({
    changed: false,
    occupied: ["custom-old"],
    sites: [{ id: "custom-old", name: "Team", url: "https://team.example/a", mapped: false }],
  });
  expect(await freeWebProfile(["web-ai"], "custom-new", list, [], "https://team.example/b")).toBe(
    "web-ai-2",
  );
});
