import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { CHATGPT_USAGE_URL } from "@t3tools/shared/usageLimits";
import { describe, expect, it, vi } from "vite-plus/test";
import { ensureLocalApi } from "~/localApi";

import { render } from "../../../test/render";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const checkedAt = "2026-10-25T16:00:00.000Z";

function managedChatGpt(instanceId: string, displayName: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("codex"),
    displayName,
    enabled: true,
    installed: true,
    version: "0.164.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [],
      unavailable: { reason: "unsupported", message: "Track usage in ChatGPT." },
      externalUsage: { label: "ChatGPT usage", url: CHATGPT_USAGE_URL },
    },
  };
}

describe("UsageLimitsPooled ChatGPT usage card", () => {
  it("shows individual API balances without averaging keys or mixing requests with dollars", async () => {
    const providers = ["Alpha", "Beta"].map((name, index): ServerProvider => ({
      ...managedChatGpt("api-samp-" + index, name),
      driver: ProviderDriverKind.make("acpRegistry"),
      auth: { status: "unknown", type: "apiKey", email: "shared@example.test" },
      usageLimits: {
        checkedAt,
        credentialFingerprint: "credential-" + index,
        windows: [
          {
            id: "api:samp:usd",
            kind: "other",
            label: "SAMP budget",
            observedAt: checkedAt,
            usedPercent: index ? 25 : 75,
            apiQuota: {
              unit: "usd",
              limit: 2,
              remaining: index ? 1.5 : 0.5,
              budgetScope: "account",
            },
          },
          {
            id: "api:samp:requests:x",
            kind: "other",
            label: "Requests",
            modelIds: ["model-x"],
            observedAt: checkedAt,
            usedPercent: 50,
            apiQuota: { unit: "requests", limit: 180, remaining: 90 },
          },
        ],
      },
    }));
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: { providers },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );
    await expect.element(screen.getByText("$0.50 / $2.00")).toBeVisible();
    await expect.element(screen.getByText("$1.50 / $2.00")).toBeVisible();
    expect(screen.getByRole("listitem").elements()).toHaveLength(2);
    await expect.element(screen.getByText("90 / 180").first()).toBeVisible();
    await expect.element(screen.getByText("Requests · model-x").first()).toBeVisible();
  });
  it("keeps separate workspaces and unidentified accounts with the same display name", async () => {
    const providers = ["work", "personal", undefined, undefined].map(
      (workspaceId, index): ServerProvider => ({
        ...managedChatGpt("profile-" + index, "Shared name"),
        auth: workspaceId
          ? { status: "authenticated", email: "shared@example.test", workspaceId }
          : { status: "unknown" },
        usageLimits: undefined,
      }),
    );
    const entry = { target: { label: "Desk" } };
    const presentations = new Map([
      [EnvironmentId.make("desk"), { entry, serverConfig: { providers } }],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );
    expect(screen.getByRole("link", { name: "Shared name" }).elements()).toHaveLength(4);
  });

  it("names the managed connections it covers", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              managedChatGpt("chatgpt_work", "ChatGPT Work"),
              managedChatGpt("chatgpt_personal", "ChatGPT Personal"),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect
      .element(screen.getByText("ChatGPT Work on Desk, ChatGPT Personal on Desk"))
      .toBeVisible();
    await expect
      .element(screen.getByText("View usage in ChatGPT with your connected account."))
      .toBeVisible();
  });

  it("shows each connected account by name and opens an unfiltered provider list", async () => {
    const mama = managedChatGpt("managed_mama", "mama");
    const profiles: ServerProvider[] = [
      {
        ...mama,
        auth: { status: "authenticated", subscriptionSharing: true, email: "mama@example.test" },
      },
      {
        ...managedChatGpt("native_mama", "mama quota source"),
        auth: {
          status: "authenticated",
          type: "chatgpt",
          email: "mama@example.test",
          label: "ChatGPT Plus Subscription",
        },
        usageLimits: {
          checkedAt,
          windows: [
            {
              id: "primary",
              kind: "session",
              label: "Session",
              windowDurationMins: 300,
              usedPercent: 14,
            },
          ],
        },
      },
      {
        ...managedChatGpt("managed_alias", "duplicate mama"),
        auth: { status: "authenticated", subscriptionSharing: true, email: "MAMA@example.test" },
      },
      managedChatGpt("managed_smith", "smith"),
    ];
    const id = EnvironmentId.make("desk");
    const entry = { target: { label: "Desk" } };
    const presentations = new Map([[id, { entry, serverConfig: { providers: profiles } }]]);
    const allPresentations = new Map([
      [
        id,
        {
          entry,
          serverConfig: {
            providers: [
              ...profiles,
              {
                ...managedChatGpt("open-code", "OpenCode Custom"),
                driver: ProviderDriverKind.make("opencode"),
                enabled: false,
                usageLimits: undefined,
              },
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled
        presentations={presentations}
        allPresentations={allPresentations}
        now={Date.parse(checkedAt)}
      />,
    );

    const rows = screen.getByRole("region", { name: "Account overview" });
    expect(rows.getByRole("listitem").elements()).toHaveLength(3);
    await expect.element(rows.getByText("duplicate mama")).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Other accounts" }))
      .not.toBeInTheDocument();
    await expect.element(rows.getByText("mama", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("86% left", { exact: true })).toBeVisible();
    {
      using menu = vi.spyOn(ensureLocalApi().contextMenu, "show").mockResolvedValue("summary");
      using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
      const row = rows.getByText("mama", { exact: true }).element().closest("li")!;
      row.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 30,
          clientY: 82,
        }),
      );
      await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
      expect(menu.mock.calls[0]?.[0].map((item) => item.id)).toEqual(["settings", "summary"]);
      expect(write.mock.calls[0]?.[0]).toContain("86%");
      expect(JSON.stringify([menu.mock.calls, write.mock.calls])).not.toMatch(
        /mama|desk|native_|example.test/i,
      );
    }
    await expect.element(screen.getByText("smith", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Numeric limits are not available yet")).toBeVisible();
    await expect
      .element(screen.getByText("mama quota source", { exact: true }))
      .not.toBeInTheDocument();

    await expect.element(screen.getByText("OpenCode Custom")).toBeVisible();
    await expect.element(screen.getByText("Provider disabled")).toBeVisible();
    await screen.getByRole("searchbox", { name: "Search accounts" }).fill("OpenCode");
    await expect.element(screen.getByText("OpenCode Custom")).toBeVisible();
    await screen.getByRole("combobox", { name: "Account status" }).selectOptions("ready");
    await expect.element(screen.getByText("No matching accounts")).toBeVisible();
    await screen.getByRole("button", { name: "Reset filters" }).click();
    await expect.element(screen.getByText("OpenCode Custom")).toBeVisible();
    using settingsMenu = vi
      .spyOn(ensureLocalApi().contextMenu, "show")
      .mockResolvedValue("settings");
    const selected = screen
      .getByRole("region", { name: "Account overview" })
      .getByRole("link", { name: "mama", exact: true })
      .element()
      .closest("li")!;
    selected.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe("/settings/providers");
      expect(screen.router?.state.location.search).toMatchObject({
        environmentId: "desk",
        instanceId: "managed_mama",
      });
    });
    expect(settingsMenu).toHaveBeenCalledOnce();
  });

  it("reports one free budget per service and marks missing forecasts without inventing a balance", async () => {
    const driver = ProviderDriverKind.make("acpRegistry");
    const profile = (id: string, slug: string, remaining?: number): ServerProvider => ({
      ...managedChatGpt(id, id),
      driver,
      usageLimits: undefined,
      auth: { status: "authenticated", type: "direct" },
      models: [{ slug, name: slug, isCustom: true, capabilities: null }],
      usageHistory: {
        performance: [],
        forecasts:
          remaining === undefined
            ? []
            : [
                {
                  scope: "account",
                  lastAt: Date.parse(checkedAt),
                  cycles: 3,
                  successes: 10,
                  tokens: 100,
                  tokenSamples: 4,
                  basis: "requests",
                  inFlight: 0,
                  requestsPerCycle: 12,
                  retryAt: null,
                  recoveryMs: null,
                  remaining,
                },
              ],
      },
    });
    const providers = [
      profile("first", "kilo-auto/free", 8),
      profile("alias", "kilo-auto/free", 5),
      profile("zen", "big-pickle"),
    ];
    const providerInstances = Object.fromEntries(
      providers.map((p) => [
        p.instanceId,
        {
          driver,
          accountTier: "free" as const,
          config: { directChat: { service: p.instanceId === "zen" ? "zen" : "kilo" } },
        },
      ]),
    );
    const entry = { target: { label: "Desk" } };
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry,
          serverConfig: { providers, settings: { providerInstances } },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );
    const summary = screen.getByRole("region", { name: "Free catalogs" });
    await expect.element(summary.getByText("Models in catalogs 2", { exact: true })).toBeVisible();
    await expect.element(summary.getByText("≈ 5 runs", { exact: true })).toBeVisible();
    await expect.element(summary.getByText("No estimate 1 of 2", { exact: true })).toBeVisible();
    await expect
      .element(summary.getByText("No known restrictions 2", { exact: true }))
      .toBeVisible();
    await expect.element(summary.getByText("Known balance", { exact: true })).toBeVisible();
    await summary.getByText("By service").click();
    await expect.element(summary.getByText("Kilo", { exact: true })).toBeVisible();
    await expect.element(summary.getByText("Forecast ≈ 5 runs", { exact: true })).toBeVisible();
    await expect.element(summary.getByText("OpenCode Zen", { exact: true })).toBeVisible();
    await expect.element(summary.getByText("No forecast", { exact: true })).toBeVisible();
  });
});
