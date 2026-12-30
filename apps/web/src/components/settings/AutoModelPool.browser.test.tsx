import { useState } from "react";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { AutoModelPool } from "./AutoModelPool";

const main: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-03-17T19:12:28.000Z",
  slashCommands: [],
  skills: [],
  displayName: "Main",
  models: ["gpt-5.4", "gpt-5.5"].map((slug) => ({
    slug,
    name: slug.toUpperCase(),
    isCustom: false,
    capabilities: null,
  })),
};
const alt = { ...main, instanceId: ProviderInstanceId.make("alternate"), displayName: "Second" };
const settings = { providerInstances: {} };
type Pool = NonNullable<ServerSettings["autoModelPool"]>;

it("selects exact model and account pairs, removes a stale entry and restores unrestricted Auto", async () => {
  const changes = vi.fn();
  function Example() {
    const [pool, setPool] = useState<Pool>([
      { instanceId: ProviderInstanceId.make("retired"), model: "old" },
    ]);
    return (
      <AutoModelPool
        providers={[main, alt]}
        disabled={false}
        settings={{ ...settings, autoModelPool: pool }}
        onChange={(patch) => {
          changes(patch.autoModelPool);
          setPool(patch.autoModelPool);
        }}
      />
    );
  }
  await using screen = await render(<Example />);
  await screen.getByRole("button", { name: /retired/ }).click();
  expect(changes).toHaveBeenLastCalledWith([]);
  await screen.getByText("Choose accounts and models").click();
  const search = screen.getByRole("searchbox");
  await search.fill("Second");
  await screen.getByRole("checkbox", { name: /GPT-5\.4/ }).click();
  const first = { instanceId: alt.instanceId, model: "gpt-5.4" };
  expect(changes).toHaveBeenLastCalledWith([first]);
  await search.fill("Main");
  await screen.getByRole("checkbox", { name: /GPT-5\.4/ }).click();
  expect(changes).toHaveBeenLastCalledWith([
    first,
    { instanceId: main.instanceId, model: "gpt-5.4" },
  ]);
  await screen.getByRole("button", { name: "Use all eligible models" }).click();
  expect(changes).toHaveBeenLastCalledWith([]);
  await expect.element(screen.getByRole("checkbox", { name: /GPT-5\.4/ })).not.toBeChecked();
});

it("keeps a large catalog collapsed, searches past the first page and hides quota-only logins", async () => {
  const catalog: ServerProvider = {
    ...main,
    models: Array.from({ length: 512 }, (_, index) => ({
      ...main.models[0]!,
      slug: "model-" + index,
      name: "Model " + index,
    })),
  };
  await using screen = await render(
    <AutoModelPool
      settings={settings}
      providers={[
        catalog,
        { ...alt, instanceId: ProviderInstanceId.make("codex-quota-123"), displayName: "Private" },
        { ...alt, hidden: true, displayName: "Private" },
      ]}
      disabled={false}
      onChange={() => {}}
    />,
  );
  expect(screen.getByRole("checkbox").all()).toHaveLength(0);
  await screen.getByText("Choose accounts and models").click();
  await expect.element(screen.getByText("Show more models")).toBeVisible();
  expect(screen.getByRole("checkbox").all()).toHaveLength(80);
  await screen.getByText("Show more models").click();
  expect(screen.getByRole("checkbox").all()).toHaveLength(160);
  const search = screen.getByRole("searchbox");
  await search.fill("model-511");
  await expect.element(screen.getByRole("checkbox", { name: "Model 511" })).toBeVisible();
  await search.fill("Private");
  await expect.element(screen.getByText("No matches found.")).toBeVisible();
  await screen.getByText("Choose accounts and models").click();
  await expect.element(search).not.toBeInTheDocument();
});

it("keeps paid accounts out even when settings are editable", async () => {
  await using screen = await render(
    <AutoModelPool
      settings={{
        providerInstances: { [main.instanceId]: { driver: main.driver, accountTier: "paid-api" } },
      }}
      providers={[main, alt]}
      disabled={false}
      onChange={() => {
        throw new Error("no update");
      }}
    />,
  );
  await screen.getByText("Choose accounts and models").click();
  await expect.element(screen.getByRole("checkbox", { name: /GPT-5\.4 Excluded/ })).toBeDisabled();
  await expect
    .element(screen.getByRole("checkbox", { name: "GPT-5.4", exact: true }))
    .toBeEnabled();
});

it("makes saved settings read-only without permission", async () => {
  await using screen = await render(
    <AutoModelPool
      settings={{
        providerInstances: { [main.instanceId]: { driver: main.driver, accountTier: "paid-api" } },
        autoModelPool: [{ instanceId: alt.instanceId, model: "gpt-5.4" }],
      }}
      providers={[main, alt]}
      disabled
      onChange={() => {
        throw new Error("read-only");
      }}
    />,
  );
  await screen.getByText("Choose accounts and models").click();
  await expect
    .element(screen.getByRole("button", { name: "Use all eligible models" }))
    .toBeDisabled();
  await expect.element(screen.getByRole("button", { name: /Remove from pool/ })).toBeDisabled();
  await expect.element(screen.getByRole("searchbox")).toBeVisible();
  expect(screen.getByRole("checkbox").all()).toHaveLength(4);
  for (const checkbox of screen.getByRole("checkbox").all())
    await expect.element(checkbox).toBeDisabled();
});
