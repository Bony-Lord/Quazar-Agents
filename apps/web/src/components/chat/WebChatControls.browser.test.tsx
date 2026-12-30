import { EnvironmentId, ProviderInstanceId, type DesktopWebChatRequest } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { act, render, stubGlobal } from "../../../test/render";
import { WebChatControls } from "./WebChatControls";

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => async () => ({ _tag: "Success" }),
}));

it("keeps a newly saved site when an older list request settles and clears it on a profile switch", async () => {
  const first = ProviderInstanceId.make("web-ai");
  const second = ProviderInstanceId.make("web-ai-other");
  const environmentId = EnvironmentId.make("env");
  const added = {
    id: "custom-001122334455667788990011",
    name: "Team Chat",
    url: "https://assistant.example/",
    mapped: false,
  };
  let finishRead!: () => void;
  const older = new Promise<{ changed: boolean; sites: (typeof added)[] }>((resolve) => {
    finishRead = () => resolve({ changed: false, sites: [] });
  });
  const bridge = vi.fn(async (request: DesktopWebChatRequest) => {
    if (request.profileId !== first) return { changed: false, sites: [] };
    if (request.mode === "sites") return older;
    return { changed: true, selected: added.id, sites: [added] };
  });
  using _bridge = stubGlobal("desktopBridge", { webChat: bridge });
  await using view = await render(
    <WebChatControls profileId={first} environmentId={environmentId} />,
  );
  await view.getByRole("button", { name: "Add site" }).click();
  await view.getByLabelText("Web chat URL").fill(added.url);
  await view.getByRole("button", { name: "Save site" }).click();
  await expect.element(view.getByRole("combobox")).toHaveValue(added.id);
  await act(async () => finishRead());
  await expect.element(view.getByRole("combobox")).toHaveValue(added.id);
  await view.rerender(<WebChatControls profileId={second} environmentId={environmentId} />);
  await expect.element(view.getByRole("combobox")).toHaveValue("chatgpt");
  await expect
    .element(view.getByRole("button", { name: "Open Team Chat" }))
    .not.toBeInTheDocument();
});

it("opens both modes inside the app and scopes remember-login to this account", async () => {
  const profileId = ProviderInstanceId.make("web-ai");
  const launch = vi.fn(async (request: DesktopWebChatRequest) => ({
    changed: false,
    remember: request.mode === "privacy" && request.remember,
    sites: [],
  }));
  using _bridge = stubGlobal("desktopBridge", { webChat: launch });
  await using view = await render(
    <WebChatControls profileId={profileId} environmentId={EnvironmentId.make("local")} />,
  );
  const toggle = view.getByRole("checkbox");
  await expect.element(toggle).not.toBeChecked();
  await toggle.click();
  await expect.element(toggle).toBeChecked();
  expect(launch).toHaveBeenCalledWith({ mode: "privacy", profileId, remember: true });
  await view.getByRole("button", { name: "Open ChatGPT", exact: true }).click();
  await view.getByRole("button", { name: "Layout ChatGPT", exact: true }).click();
  for (const mode of ["open", "layout"])
    expect(launch).toHaveBeenCalledWith({ mode, site: "chatgpt", profileId });
});

it("adds and selects a custom web provider, opens mapping and removes its session", async () => {
  const profileId = ProviderInstanceId.make("web-ai");
  const id = "custom-001122334455667788990011";
  const added = { id, name: "Team Chat", url: "https://assistant.example/chat", mapped: false };
  const bridge = vi.fn(async (request: DesktopWebChatRequest) => {
    if (request.mode === "sites") return { changed: false, sites: [] };
    if (request.mode === "addSite") return { changed: true, selected: id, sites: [added] };
    if (request.mode === "removeSite") return { changed: true, sites: [] };
    return { changed: false };
  });
  using _bridge = stubGlobal("desktopBridge", { webChat: bridge });
  await using view = await render(
    <WebChatControls profileId={profileId} environmentId={EnvironmentId.make("env")} />,
  );
  await view.getByRole("button", { name: "Add site" }).click();
  await view.getByLabelText("Site name (optional)").fill(added.name);
  await view.getByLabelText("Web chat URL").fill(added.url);
  await view.getByRole("button", { name: "Save site" }).click();
  await expect.element(view.getByRole("combobox")).toHaveValue(id);
  expect(bridge).toHaveBeenCalledWith({
    mode: "addSite",
    profileId,
    name: added.name,
    url: added.url,
  });
  await view.getByRole("button", { name: "Layout Team Chat" }).click();
  expect(bridge).toHaveBeenCalledWith({ mode: "layout", profileId, site: id });
  await view.getByRole("button", { name: "Remove site" }).click();
  await view.getByRole("button", { name: "Confirm removal" }).click();
  expect(bridge).toHaveBeenCalledWith({ mode: "removeSite", profileId, site: id });
  await expect.element(view.getByRole("combobox")).toHaveValue("chatgpt");
});

it("removes the empty profile after the last built-in login is cleared", async () => {
  const profileId = ProviderInstanceId.make("web-ai-2");
  const onEmpty = vi.fn(async () => true);
  const launch = vi.fn(async (request: DesktopWebChatRequest) => ({
    changed: request.mode === "removeSite",
    sites: [],
    occupied: request.mode === "removeSite" ? [] : ["chatgpt"],
  }));
  using _bridge = stubGlobal("desktopBridge", { webChat: launch });
  await using view = await render(
    <WebChatControls
      profileId={profileId}
      environmentId={EnvironmentId.make("local")}
      onEmpty={onEmpty}
    />,
  );
  await view.getByRole("button", { name: "Remove site" }).click();
  await view.getByRole("button", { name: "Confirm removal" }).click();
  expect(launch).toHaveBeenCalledWith({ mode: "removeSite", profileId, site: "chatgpt" });
  expect(onEmpty).toHaveBeenCalledOnce();
});

it("keeps a login opened while the initial site list was loading", async () => {
  const profileId = ProviderInstanceId.make("web-ai");
  let finish!: () => void;
  const first = new Promise<{ changed: boolean; occupied: string[] }>((resolve) => {
    finish = () => resolve({ changed: false, occupied: [] });
  });
  let opened = false;
  const launch = async (request: DesktopWebChatRequest) => {
    if (request.mode === "open") opened = true;
    return opened ? { changed: false, occupied: ["chatgpt"], remember: true } : first;
  };
  using _bridge = stubGlobal("desktopBridge", { webChat: launch });
  await using view = await render(
    <WebChatControls profileId={profileId} environmentId={EnvironmentId.make("local")} />,
  );
  await view.getByRole("button", { name: "Open ChatGPT", exact: true }).click();
  await expect.element(view.getByRole("button", { name: "Remove site" })).toBeVisible();
  await act(async () => finish());
  await expect.element(view.getByRole("checkbox")).toBeChecked();
  await expect.element(view.getByRole("button", { name: "Remove site" })).toBeVisible();
});

it("selects a built-in site instead of adding another path on its origin", async () => {
  const profileId = ProviderInstanceId.make("web-ai");
  const launch = vi.fn(async () => ({ changed: false, sites: [] }));
  using _bridge = stubGlobal("desktopBridge", { webChat: launch });
  await using view = await render(
    <WebChatControls profileId={profileId} environmentId={EnvironmentId.make("env")} />,
  );
  await view.getByRole("button", { name: "Add site" }).click();
  await view.getByLabelText("Web chat URL").fill("gemini.google.com/other");
  await view.getByRole("button", { name: "Save site" }).click();
  await expect.element(view.getByRole("combobox")).toHaveValue("gemini");
  expect(launch).not.toHaveBeenCalledWith(expect.objectContaining({ mode: "addSite" }));
});
