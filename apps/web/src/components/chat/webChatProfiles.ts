import type { DesktopWebChatResult } from "@t3tools/contracts";

export function webProfileNumber(id: string) {
  if (id === "web-ai") return 1;
  return /^web-ai-\d+$/u.test(id) ? Number(id.slice(7)) : undefined;
}

// UUID profiles predate numbered profiles. Keep their IDs and their saved sessions.
export async function freeWebProfile(
  profiles: readonly string[],
  site: string,
  list: (id: string) => Promise<DesktopWebChatResult>,
  reserved: readonly string[] = [],
  customUrl?: string,
) {
  const ordered = [...profiles].sort(
    (a, b) => (webProfileNumber(a) ?? Infinity) - (webProfileNumber(b) ?? Infinity),
  );
  for (const id of ordered) {
    const result = await list(id);
    if (result.error || !result.occupied) throw Error(result.error ?? "Could not load web chats.");
    if (result.occupied.includes(site)) continue;
    if (
      customUrl &&
      result.sites?.some((entry) => new URL(entry.url).origin === new URL(customUrl).origin)
    )
      continue;
    return id;
  }
  const used = new Set([...ordered, ...reserved]);
  if (!used.has("web-ai")) return "web-ai";
  let number = 2;
  while (used.has("web-ai-" + number)) number++;
  return "web-ai-" + number;
}
