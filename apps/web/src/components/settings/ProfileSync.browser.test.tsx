import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type DesktopProfileSyncRequest,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ProfileSyncForm } from "./ProfileSync";
import { decryptProfile, encryptProfile, exportProfile } from "./ProfileSync.logic";
import "~/index.css";

const password = "A local test passphrase";
const repository = "person/qagents-private";
const revision = "a".repeat(40);
const makeArchive = () =>
  encryptProfile(
    exportProfile(
      {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [ProviderInstanceId.make("codex-test")]: {
            driver: ProviderDriverKind.make("codex"),
            displayName: "Office",
            enabled: true,
          },
        },
        agentWorkModes: ["economy"],
      },
      { accounts: true, preferences: true, note: "<b>Next step</b>" },
    ),
    password,
  );

it("previews an encrypted transfer as text and applies only selected changes", async () => {
  const archive = await makeArchive();
  const apply = vi.fn(async () => {});
  const sync = vi.fn(async () => ({ revision, archive }));
  await using view = await render(
    <ProfileSyncForm ru={false} settings={DEFAULT_SERVER_SETTINGS} apply={apply} sync={sync} />,
  );
  await view.getByRole("checkbox", { name: /GitHub/ }).click();
  await view.getByPlaceholder("owner/qagents-private").fill(repository);
  const field = view.getByLabelText(/Archive password/);
  await field.fill(password);
  await view.getByRole("button", { name: "Read from GitHub" }).click();
  await expect.element(view.getByText("<b>Next step</b>")).toBeVisible();
  expect(sync).toHaveBeenCalledWith({ action: "read", repository });
  expect(apply).not.toHaveBeenCalled();
  await expect.element(view.getByText(/New, disabled.*codex-test/)).toBeVisible();
  await view.getByRole("checkbox", { name: /Work modes/ }).click();
  await view.getByRole("button", { name: "Apply selection" }).click();
  await expect.element(view.getByText("Settings transferred.")).toBeVisible();
  expect(apply).toHaveBeenCalledWith(
    expect.objectContaining({
      changes: [
        expect.objectContaining({
          operation: "create",
          instance: expect.objectContaining({ enabled: false }),
        }),
      ],
      patch: {},
    }),
  );
  await expect.element(field).toHaveValue("");
});

it("requires confirmation to replace an archive and rereads after a write conflict", async () => {
  const archive = await makeArchive();
  const sync = vi.fn(async (request: DesktopProfileSyncRequest) =>
    request.action === "write" ? { error: "conflict" as const } : { revision, archive },
  );
  await using view = await render(
    <ProfileSyncForm ru={false} settings={DEFAULT_SERVER_SETTINGS} apply={vi.fn()} sync={sync} />,
  );
  await view.getByRole("checkbox", { name: /GitHub/ }).click();
  await view.getByPlaceholder("owner/qagents-private").fill(repository);
  await view.getByLabelText(/Archive password/).fill(password);
  const write = view.getByRole("button", { name: "Write to GitHub" });
  await write.click();
  const replace = view.getByRole("button", { name: "Replace GitHub archive" });
  await expect.element(replace).toBeEnabled();
  expect(sync).toHaveBeenCalledTimes(1);
  await replace.click();
  await expect
    .element(view.getByRole("alert"))
    .toHaveTextContent("The revision changed. Read the archive again first.");
  expect(sync).toHaveBeenLastCalledWith({
    action: "write",
    repository,
    revision,
    archive: expect.stringMatching(/^qagents1[.]/),
  });
  expect(JSON.stringify(sync.mock.calls)).not.toContain(password);
  await write.click();
  await expect.element(replace).toBeEnabled();
  expect(sync).toHaveBeenLastCalledWith({ action: "read", repository });
});

it("rotates the verified revision without applying filters or exposing either password to GitHub", async () => {
  const archive = await makeArchive();
  const next = "Second passphrase to use";
  const sync = vi.fn(async (_input: DesktopProfileSyncRequest) => ({ revision, archive }));
  const apply = vi.fn();
  await using view = await render(
    <ProfileSyncForm ru={false} settings={DEFAULT_SERVER_SETTINGS} apply={apply} sync={sync} />,
  );
  await view.getByRole("checkbox", { name: /GitHub/ }).click();
  await view.getByPlaceholder("owner/qagents-private").fill(repository);
  await view.getByLabelText(/Archive password/).fill(password);
  await view.getByRole("button", { name: "Read from GitHub" }).click();
  await view.getByText("Change GitHub archive password").click();
  await view.getByRole("checkbox", { name: /Work modes/ }).click();
  await view.getByLabelText(/New password/).fill(next);
  const confirm = view.getByLabelText("Confirm password");
  await confirm.fill("does not match");
  const button = view.getByRole("button", { name: "Re-encrypt and replace on GitHub" });
  await expect.element(button).toBeDisabled();
  expect(sync).toHaveBeenCalledTimes(1);
  await confirm.fill(next);
  await button.click();
  await expect.element(view.getByText("Archive password changed.")).toBeVisible();
  expect(apply).not.toHaveBeenCalled();
  const write = sync.mock.calls[1]?.[0];
  expect(write).toMatchObject({ action: "write", repository, revision });
  if (write?.action !== "write") throw new Error("Missing archive");
  const requests = JSON.stringify(sync.mock.calls);
  expect(requests).not.toContain(password);
  expect(requests).not.toContain(next);
  expect(await decryptProfile(write.archive, next)).toEqual(
    await decryptProfile(archive, password),
  );
  await expect(decryptProfile(write.archive, password)).rejects.toThrow();
});
