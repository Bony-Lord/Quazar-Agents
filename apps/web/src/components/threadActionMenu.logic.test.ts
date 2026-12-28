import { describe, expect, it, vi } from "vite-plus/test";
import * as locale from "~/i18n/snapshot";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";

import {
  buildThreadActionMenuItems,
  buildDraftActionMenuItems,
  snoozeMenuLabel,
  planThreadFolderMove,
  threadFolderDestinations,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  projectFilter: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it("translates native menus when opened, preserving branch and folder names", () => {
    const snapshot = locale.getI18nSnapshot();
    using _language = vi
      .spyOn(locale, "getI18nSnapshot")
      .mockReturnValue({ ...snapshot, locale: "ru" });
    expect(
      [60, 120, 300].map((minutes) =>
        snoozeMenuLabel({ ...baseState.snoozePresets[0]!, id: `after:${minutes}` }),
      ),
    ).toEqual(["Через 1 час", "Через 2 часа", "Через 5 часов"]);
    const menu = buildThreadActionMenuItems({
      ...baseState,
      canFind: true,
      branch: "feat/$1",
      projectFilter: { isActive: false, label: "Archive" },
      folderDestinations: [{ id: "move-folder:origin", label: "Delete" }],
    });
    expect(menu.find((item) => item.id === "rename")?.label).toBe("Переименовать чат");
    expect(menu.find((item) => item.id === "archive")?.label).toBe("Архивировать чат");
    expect(menu.find((item) => item.id === "move-folder")?.children?.[0]?.label).toBe("Delete");
    const more = menu.find((item) => item.id === "more");
    expect(more?.label).toBe("Ещё");
    expect(more?.children?.find((item) => item.id === "new-thread-on-branch")?.label).toBe(
      "Новый чат в ветке feat/$1",
    );
    expect(more?.children?.find((item) => item.id === "filter-by-project")?.label).toBe(
      "Только проект Archive",
    );
    expect(more?.children?.find((item) => item.id === "auto-settle")?.children?.[1]?.label).toBe(
      "Никогда",
    );
    expect(
      buildDraftActionMenuItems({ hasBranch: false, hasProject: false, hasPath: true })[0]?.label,
    ).toBe("Копировать путь");
    _language.mockReturnValue({ ...snapshot, locale: "en" });
    expect(buildThreadActionMenuItems(baseState)[0]?.label).toBe("Rename thread");
  });
  it("offers live folders in the chat's environment including its original project", () => {
    const environmentId = EnvironmentId.make("local");
    const projectId = ProjectId.make("origin");
    const folderProjectId = ProjectId.make("current");
    const projects = [
      { environmentId, id: projectId, title: "Original", workspaceRoot: "/original" },
      { environmentId, id: folderProjectId, title: "Current", workspaceRoot: "/current" },
      {
        environmentId,
        id: ProjectId.make("closed"),
        title: "Archived",
        workspaceRoot: "/closed",
        archivedAt: "2026-08-01T00:00:00Z",
      },
      {
        environmentId: EnvironmentId.make("remote"),
        id: ProjectId.make("target"),
        title: "Remote",
        workspaceRoot: "/remote",
      },
    ];
    const folders = threadFolderDestinations(
      { environmentId, projectId, folderProjectId },
      projects,
    );
    expect(folders.map((folder) => folder.id)).toEqual(["move-folder:origin"]);
    const chat = { environmentId, projectId, folderProjectId };
    const moved = { environmentId, projectId };
    expect(planThreadFolderMove([chat, moved], [projects[0]!])).toEqual([
      { thread: chat, before: folderProjectId, after: null },
    ]);
    expect(planThreadFolderMove([moved], [projects[1]!])).toEqual([
      { thread: moved, before: null, after: folderProjectId },
    ]);
    expect(planThreadFolderMove([chat], [projects[2]!])).toBeNull();
    expect(planThreadFolderMove([chat], [projects[3]!])).toBeNull();
    expect(planThreadFolderMove([chat], projects)).toBeNull();
    expect(
      planThreadFolderMove(
        [chat, { ...chat, environmentId: EnvironmentId.make("remote") }],
        [projects[0]!],
      ),
    ).toBeNull();
    expect(
      buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        folderDestinations: folders,
      }).find((item) => item.id === "move-folder"),
    ).toMatchObject({
      disabled: true,
      children: [{ id: "move-folder:origin", disabled: true }],
    });
  });
  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      const choices = [...items, ...(items.find((item) => item.id === "more")?.children ?? [])];
      expect(
        choices
          .filter((item) => item.disabled)
          .map((item) => item.id)
          .sort(),
      ).toEqual(expected.toSorted());
      expect(
        choices.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("disables archive and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(
      items
        .find((item) => item.id === "more")
        ?.children?.find((item) => item.id === "turn-into-project")?.disabled,
    ).toBe(true);
  });

  it("keeps common actions visible and omits unavailable paths and project settings", () => {
    const items = buildThreadActionMenuItems(baseState);
    expect(items.map((item) => item.id)).toEqual([
      "rename",
      "pin",
      "settle",
      "mark-unread",
      "copy-thread",
      "archive",
      "more",
    ]);
    const more = items.at(-1)?.children?.map((item) => item.id);
    expect(more).toContain("delete");
    expect(more).not.toContain("copy-path");
    expect(more).not.toContain("project-settings");
  });
});
