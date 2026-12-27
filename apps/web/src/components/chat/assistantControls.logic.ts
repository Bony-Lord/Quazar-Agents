import type { OrchestrationV2TurnItemStatus } from "@t3tools/contracts";

type Action = {
  readonly id: string;
  readonly type: string;
  readonly status: OrchestrationV2TurnItemStatus;
  readonly toolSurface?: string | undefined;
  readonly toolName?: string | null | undefined;
};

const operations: Record<string, readonly [string, string]> = {
  click: ["Нажатие", "Click"],
  drag: ["Перетаскивание", "Drag"],
  hover: ["Наведение", "Hover"],
  type_text: ["Ввод текста", "Typing"],
  set_value: ["Заполнение поля", "Filling a field"],
  press_key: ["Сочетание клавиш", "Key press"],
  scroll: ["Прокрутка", "Scrolling"],
  screenshot: ["Снимок окна", "Window capture"],
  zoom: ["Просмотр области", "Inspecting a region"],
  get_app_state: ["Чтение окна", "Reading a window"],
  list_apps: ["Поиск приложения", "Finding an app"],
  run_steps: ["Действия в приложении", "App actions"],
};
const states = {
  idle: ["Ожидает", "Idle"],
  pending: ["В очереди", "Queued"],
  running: ["В работе", "Running"],
  waiting: ["Ожидает", "Waiting"],
  completed: ["Готово", "Done"],
  failed: ["Ошибка", "Failed"],
  cancelled: ["Отменено", "Cancelled"],
  interrupted: ["Прервано", "Interrupted"],
} satisfies Record<OrchestrationV2TurnItemStatus, [string, string]>;

// Use a small vocabulary. Native tool titles, arguments and results can include
// typed passwords, window titles or private page text.
export function assistantActivity(items: readonly Action[], ru: boolean) {
  const list: { id: string; running: boolean; label: string; status: string }[] = [];
  const locale = ru ? 0 : 1;
  for (let i = items.length - 1; i >= 0 && list.length < 5; i--) {
    const item = items[i]!;
    const name = item.toolName?.toLowerCase() ?? "";
    if (
      item.toolSurface !== "computer" &&
      item.toolSurface !== "browser" &&
      !(
        item.type === "dynamic_tool" &&
        /(?:^|__|[./:])(?:mt[-_]desktop|computer[-_]use)(?:__|[./:])/.test(name)
      )
    )
      continue;
    const verb = name.split(/__|[./:]/).at(-1) ?? "";
    const browser = item.toolSurface === "browser" || verb.startsWith("browser_");
    const op = verb.replace(/^browser_/, "");
    const label = Object.hasOwn(operations, op) ? operations[op]?.[locale] : undefined;
    list.push({
      id: item.id,
      running: item.status === "running",
      label:
        label ??
        (browser ? (ru ? "Браузер" : "Browser") : ru ? "Управление ПК" : "Desktop control"),
      status: states[item.status][locale],
    });
  }
  return list.reverse();
}

export function assistantGuidance(text: string, desktop: boolean, ru: boolean): string {
  const message = text.trim();
  if (!desktop || !message) return message;
  return (
    message +
    "\n\n" +
    (ru
      ? "Управление ПК. В рамках разрешений используй инструменты приложения и идентификаторы элементов. Проверяй результат действий, делай снимки только при необходимости. При паузе прекрати ввод. Не меняй VPN и не выполняй внешних действий без моего поручения."
      : "Desktop control. Respect permissions and prefer app tools and element IDs. Verify actions, capture only when needed and stop input when paused. Leave the VPN alone and take external actions only when I ask.")
  );
}
