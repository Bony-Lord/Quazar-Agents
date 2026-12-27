import type {
  DesktopSetupRequest,
  DesktopSetupResult,
  GatewayConnectInput,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render, stubGlobal } from "../../../test/render";
import { LocalModelSetup } from "./LocalModelSetup";
import { GitHubSetup } from "./GitHubSetup";

it("only connects a downloaded model, using a separate local account without credentials", async () => {
  const send = vi.fn(async (request: DesktopSetupRequest): Promise<DesktopSetupResult> => {
    if (request.action === "listModels") return { models: [] };
    if (request.action === "pull") return { models: [request.model] };
    if (request.action === "testModel") return { matched: true, elapsedMs: 147 };
    throw Error("Unexpected request");
  });
  using _bridge = stubGlobal("desktopBridge", {
    desktopSetup: send,
    getClientPlatform: () => "win32",
  });
  const connect = vi.fn(async (_input: GatewayConnectInput) => true);
  await using view = await render(
    <LocalModelSetup disabled={false} accounts={{}} connect={connect} />,
  );
  await view.getByText("Local models · Ollama").click();
  expect(send).not.toHaveBeenCalled();
  await view.getByRole("button", { name: "Check installation" }).click();
  await view.getByRole("button", { name: "Download", exact: true }).first().click();
  await view.getByRole("button", { name: "Test", exact: true }).click();
  await expect.element(view.getByRole("status")).toHaveTextContent("Replied OK · 147 ms");
  expect(connect).not.toHaveBeenCalled();
  await view.getByRole("button", { name: "Connect", exact: true }).click();
  expect(connect).toHaveBeenCalledOnce();
  const input = connect.mock.calls[0]?.[0];
  expect(input).toMatchObject({
    baseUrl: "http://127.0.0.1:11434/v1",
    direct: true,
    presetId: "local-openai-compatible",
    models: "gemma3:1b",
    accountId: expect.any(String),
  });
  expect(input).not.toHaveProperty("apiKey");
});

it("keeps the active profile when the native GitHub switch is cancelled", async () => {
  const send = vi.fn(async (request: DesktopSetupRequest): Promise<DesktopSetupResult> => {
    if (request.action === "githubAccounts")
      return {
        accounts: [
          { login: "me", active: true },
          { login: "work", active: false },
        ],
      };
    return { error: "cancelled" };
  });
  using _bridge = stubGlobal("desktopBridge", {
    desktopSetup: send,
    getClientPlatform: () => "win32",
  });
  const select = vi.fn();
  await using view = await render(<GitHubSetup ru={false} onAccount={select} />);
  await view.getByRole("button", { name: "GitHub CLI accounts" }).click();
  expect(select).toHaveBeenCalledWith("me");
  await view.getByRole("button", { name: "work", exact: true }).click();
  expect(send).toHaveBeenLastCalledWith({ action: "switchGitHub", login: "work", russian: false });
  expect(select).toHaveBeenCalledOnce();
  await expect
    .element(view.getByRole("button", { name: "me", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
});
