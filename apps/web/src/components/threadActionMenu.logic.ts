import { uiFormat, uiText } from "~/i18n/uiText";
import { getI18nSnapshot } from "~/i18n/snapshot";
import type { ContextMenuItem, EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { SnoozePreset } from "@t3tools/client-runtime/state/thread-settled";

export type ThreadActionMenuId =
  | "find"
  | "new-thread-on-branch"
  | "filter-by-project"
  | "turn-into-project"
  | "move-folder"
  | "pin-in-folder"
  | "unpin-in-folder"
  | "reset-folder-order"
  | `move-folder:${string}`
  | "project-settings"
  | "pin"
  | "unpin"
  | "settle"
  | "unsettle"
  | "auto-settle"
  | "auto-settle:enabled"
  | "auto-settle:disabled"
  | "snooze"
  | `snooze:${string}`
  | "unsnooze"
  | "rename"
  | "regenerate-title"
  | "mark-unread"
  | "share-guest"
  | "copy"
  | "copy-path"
  | "copy-branch"
  | "copy-thread"
  | "copy-thread-id"
  | "more"
  | "archive"
  | "delete";

export type DraftActionMenuId =
  | "copy"
  | "copy-path"
  | "copy-branch"
  | "project-settings"
  | "discard";

export function buildDraftActionMenuItems(options: {
  readonly hasPath: boolean;
  readonly hasBranch: boolean;
  readonly hasProject: boolean;
}): ReadonlyArray<ContextMenuItem<DraftActionMenuId>> {
  return [
    ...(options.hasPath
      ? [{ id: "copy-path" as const, label: uiText("Copy path"), icon: "folder" }]
      : []),
    ...(options.hasBranch
      ? [{ id: "copy-branch" as const, label: uiText("Copy branch"), icon: "git-branch" }]
      : []),
    ...(options.hasProject
      ? [{ id: "project-settings" as const, label: uiText("Project settings"), icon: "settings" }]
      : []),
    {
      id: "discard",
      label: uiText("Discard draft"),
      icon: "trash",
      destructive: true,
      separatorBefore: true,
    },
  ];
}

export interface ThreadActionMenuState {
  readonly canOperate: boolean;
  readonly canFind?: boolean;
  readonly hasWorkspacePath?: boolean;
  readonly hasProjectSettings?: boolean;
  readonly branch: string | null;
  readonly projectFilter: {
    readonly label: string;
    readonly isActive: boolean;
  } | null;
  readonly isPinned: boolean;
  readonly folderPin?: boolean;
  readonly hasFolderOrder?: boolean;
  readonly isSettled: boolean;
  readonly autoSettleEnabled: boolean;
  readonly isSnoozed: boolean;
  readonly canSnoozeNow: boolean;
  readonly isRegeneratingTitle: boolean;
  /** Archive rejects attached providers, so disable it while running. */
  readonly isRunning: boolean;
  readonly supports: {
    readonly settlement: boolean;
    readonly autoSettleOptOut: boolean;
    readonly snooze: boolean;
    readonly pinning: boolean;
    readonly titleRegeneration: boolean;
  };
  readonly snoozePresets: ReadonlyArray<SnoozePreset>;
  /** Guest links need their own grant, so the caller checks it instead of `canOperate`. */
  readonly canShareWithGuest?: boolean;
  /** A No project thread with its own folder, on a server that can promote it. */
  readonly canTurnIntoProject?: boolean;
  readonly folderDestinations?: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>;
}

export function planThreadFolderMove<
  T extends {
    environmentId: EnvironmentId;
    projectId: ProjectId;
    folderProjectId?: ProjectId | null | undefined;
  },
>(
  threads: readonly T[],
  projects: readonly {
    environmentId: EnvironmentId;
    id: ProjectId;
    archivedAt?: string | null | undefined;
  }[],
) {
  const changes: Array<{ thread: T; before: ProjectId | null; after: ProjectId | null }> = [];
  for (const thread of threads) {
    const destinations = projects.filter(
      (project) => project.environmentId === thread.environmentId && project.archivedAt == null,
    );
    if (destinations.length !== 1) return null;
    const target = destinations[0]!.id;
    if (target === (thread.folderProjectId ?? thread.projectId)) continue;
    changes.push({
      thread,
      before: thread.folderProjectId ?? null,
      after: target === thread.projectId ? null : target,
    });
  }
  return changes;
}

export function threadFolderDestinations(
  thread: {
    environmentId: EnvironmentId;
    projectId: ProjectId;
    folderProjectId?: ProjectId | null;
  },
  projects: ReadonlyArray<{
    environmentId: EnvironmentId;
    id: ProjectId;
    title: string;
    workspaceRoot: string;
    archivedAt?: string | null | undefined;
  }>,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  const current = thread.folderProjectId ?? thread.projectId;
  return projects
    .filter(
      (project) =>
        project.environmentId === thread.environmentId &&
        project.archivedAt == null &&
        project.id !== current,
    )
    .map((project) => ({
      id: `move-folder:${project.id}`,
      label: project.title,
      detail: project.workspaceRoot,
    }));
}

/** Local navigation, read markers, and copying remain available to read-only clients. */
export function threadActionRequiresOperate(action: ThreadActionMenuId): boolean {
  return ![
    "pin-in-folder",
    "unpin-in-folder",
    "reset-folder-order",
    "find",
    "new-thread-on-branch",
    "project-settings",
    "mark-unread",
    "share-guest",
    "copy",
    "copy-path",
    "copy-branch",
    "copy-thread",
    "copy-thread-id",
    "more",
  ].includes(action);
}

// Keep the preset id, the exact wake time and the configured clock format.
// RelativeTimeFormat supplies the correct Russian case for e.g. 1, 2 and 5 hours.
export function snoozeMenuLabel(preset: SnoozePreset) {
  const { locale } = getI18nSnapshot();
  if (!locale.startsWith("ru")) return preset.label;
  const duration = /^after:(\d+)$/.exec(preset.id);
  if (duration) {
    const minutes = Number(duration[1]);
    const unit = minutes % 1440 === 0 ? 1440 : minutes % 60 === 0 ? 60 : 1;
    const label = new Intl.RelativeTimeFormat(locale).format(
      minutes / unit,
      unit === 1440 ? "day" : unit === 60 ? "hour" : "minute",
    );
    return label[0]!.toLocaleUpperCase(locale) + label.slice(1);
  }
  const label = uiText(preset.label, locale);
  if (label !== preset.label || !preset.id.startsWith("at:")) return label;
  return new Date(preset.snoozedUntil).toLocaleDateString(locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

export function buildThreadActionMenuItems(
  state: ThreadActionMenuState,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  const items: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> = [
    ...(state.canFind
      ? [{ id: "find" as const, label: uiText("Find in thread"), icon: "text-search" }]
      : []),
    ...(state.branch
      ? [
          {
            id: "new-thread-on-branch" as const,
            label: uiFormat("New thread on {0}", [state.branch]),
            icon: "message-square-plus",
          },
        ]
      : []),
    ...(state.folderDestinations?.length
      ? [
          {
            id: "move-folder" as const,
            label: uiText("Move to folder"),
            icon: "folder",
            detail: uiText("The thread will keep its working directory"),
            children: state.folderDestinations,
          },
        ]
      : []),
    ...(state.folderPin !== undefined
      ? [
          state.folderPin
            ? {
                id: "unpin-in-folder" as const,
                label: uiText("Unpin in this project"),
                icon: "pin-off",
              }
            : { id: "pin-in-folder" as const, label: uiText("Pin in this project"), icon: "pin" },
          ...(state.hasFolderOrder
            ? [
                {
                  id: "reset-folder-order" as const,
                  label: uiText("Sort by activity"),
                  icon: "history",
                },
              ]
            : []),
        ]
      : []),
    ...(state.supports.pinning
      ? [
          state.isPinned
            ? { id: "unpin" as const, label: uiText("Unpin thread"), icon: "pin-off" }
            : {
                id: "pin" as const,
                label: uiText(
                  state.folderPin === undefined ? "Pin thread" : "Pin above all projects",
                ),
                icon: "pin",
              },
        ]
      : []),
    ...(state.supports.settlement
      ? [
          state.isSettled
            ? { id: "unsettle" as const, label: uiText("Reopen thread"), icon: "circle-check" }
            : { id: "settle" as const, label: uiText("Mark as done"), icon: "circle-check" },
        ]
      : []),
    ...(state.supports.snooze
      ? [
          state.isSnoozed
            ? { id: "unsnooze" as const, label: uiText("Wake thread"), icon: "clock" }
            : {
                id: "snooze" as const,
                label: uiText("Snooze"),
                icon: "clock",
                disabled: !state.canSnoozeNow,
                children: [
                  ...state.snoozePresets.map((preset) => ({
                    id: `snooze:${preset.id}` as const,
                    label: snoozeMenuLabel(preset),
                    detail: preset.whenLabel,
                  })),
                  {
                    id: "snooze:custom" as const,
                    label: uiText("Custom…"),
                    separatorBefore: state.snoozePresets.length > 0,
                  },
                ],
              },
        ]
      : []),
    { id: "rename", label: uiText("Rename thread"), icon: "pencil" },
    ...(state.supports.titleRegeneration
      ? [
          {
            id: "regenerate-title" as const,
            label: uiText(state.isRegeneratingTitle ? "Regenerating…" : "Regenerate title"),
            icon: "refresh-cw",
            disabled: state.isRegeneratingTitle,
          },
        ]
      : []),
    { id: "mark-unread", label: uiText("Mark unread"), icon: "mail-open" },
    ...(state.canShareWithGuest
      ? [{ id: "share-guest" as const, label: uiText("Share with guest"), icon: "user-plus" }]
      : []),
    ...(state.projectFilter
      ? [
          {
            id: "filter-by-project" as const,
            label: state.projectFilter.isActive
              ? uiText("Show all projects")
              : uiFormat("Filter by {0}", [state.projectFilter.label]),
            icon: "folder-tree",
          },
        ]
      : []),
    ...(state.canTurnIntoProject
      ? [
          {
            id: "turn-into-project" as const,
            label: uiText("Turn into project"),
            icon: "folder-plus",
            disabled: state.isRunning,
          },
        ]
      : []),
    ...(state.supports.autoSettleOptOut
      ? [
          {
            id: "auto-settle" as const,
            label: uiText("Auto-settle behavior"),
            icon: "timer",
            children: [
              {
                id: "auto-settle:enabled" as const,
                label: uiText("Follow settings"),
                checked: state.autoSettleEnabled,
              },
              {
                id: "auto-settle:disabled" as const,
                label: uiText("Never"),
                checked: !state.autoSettleEnabled,
              },
            ],
          },
        ]
      : []),
    { id: "copy-thread", label: uiText("Copy thread link"), icon: "link" },
    ...(state.hasWorkspacePath
      ? [{ id: "copy-path" as const, label: uiText("Copy path"), icon: "folder" }]
      : []),
    ...(state.branch
      ? [{ id: "copy-branch" as const, label: uiText("Copy branch"), icon: "git-branch" }]
      : []),
    { id: "copy-thread-id", label: uiText("Copy thread ID"), icon: "hash" },
    ...(state.hasProjectSettings
      ? [{ id: "project-settings" as const, label: uiText("Project settings"), icon: "settings" }]
      : []),
    {
      id: "archive",
      label: uiText("Archive thread"),
      icon: "archive",
      disabled: state.isRunning,
      separatorBefore: true,
    },
    {
      id: "delete",
      label: uiText("Delete"),
      destructive: true,
      icon: "trash",
      separatorBefore: true,
    },
  ];
  const availableItems = state.canOperate
    ? items
    : items.map((item) =>
        threadActionRequiresOperate(item.id)
          ? {
              ...item,
              disabled: true,
              ...(item.children
                ? { children: item.children.map((child) => ({ ...child, disabled: true })) }
                : {}),
            }
          : item,
      );
  const visibleActions: ReadonlyArray<ThreadActionMenuId> = [
    "rename",
    "move-folder",
    "pin",
    "unpin",
    "settle",
    "unsettle",
    "mark-unread",
    "find",
    "copy-thread",
    "archive",
  ];
  return [
    ...visibleActions.flatMap((id) => availableItems.filter((item) => item.id === id)),
    {
      id: "more",
      label: uiText("More actions"),
      children: availableItems.filter((item) => !visibleActions.includes(item.id)),
    },
  ];
}
