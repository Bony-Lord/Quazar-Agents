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
        /(?:^|__|[./:])(?:(?:qagents|mt)[-_]desktop|computer[-_]use)(?:__|[./:])/.test(name)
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

export function assistantGuidance(
  text: string,
  desktop: boolean,
  ru: boolean,
  quazarAssistant = false,
  quiet = false,
): string {
  const message = text.trim();
  if (!message) return "";
  const guidance: string[] = [];
  if (quazarAssistant) {
    guidance.push(
      ru
        ? "Режим Quazar Assistant. Считай окном назначения приложение Quazar Agents. Сначала прочитай его состояние и текущие настройки, затем помоги настроить приложение через разрешённые инструменты. Не отказывай только потому, что нужно войти в окно Quazar Agents. Если возможность или разрешение отсутствует, назови конкретный блокер и продолжи доступными шагами. Не обходи системные разрешения, учётные данные, защитные диалоги или VPN."
        : "Quazar Assistant mode. Treat the Quazar Agents app as the target window. Read its current state and settings first, then configure it with allowed tools. Do not refuse only because entering the Quazar Agents window is needed. If a capability or permission is missing, name the exact blocker and continue with available steps. Never bypass OS permissions, credentials, security prompts or VPN controls.",
    );
  }
  if (quiet && (desktop || quazarAssistant)) {
    guidance.push(
      ru
        ? "Не беспокоить. Можно только прочитать список приложений и доступный текст окна через list_apps и get_app_state с ocr=never. Не меняй фокус, сеанс, буфер обмена, ввод и настройки. Не открывай окна, запросы разрешений и снимки. Если этого недостаточно, дождись ответа пользователя в чате."
        : "Do Not Disturb. Only use list_apps and get_app_state with ocr=never to read accessible text. Do not change focus, session, clipboard, input, or settings. Do not open windows or permission prompts or take screenshots. If blocked, wait for the user in chat.",
    );
  } else if (desktop) {
    guidance.push(
      ru
        ? "Управление ПК. В рамках разрешений используй инструменты приложения и идентификаторы элементов. Проверяй результат действий, делай снимки только при необходимости. При паузе прекрати ввод."
        : "Desktop control. Respect permissions and prefer app tools and element IDs. Verify actions, capture only when needed and stop input when paused.",
    );
  }
  if (!guidance.length) return message;
  guidance.push(
    ru
      ? "Не меняй VPN и не выполняй внешних действий без моего поручения."
      : "Leave the VPN alone and take external actions only when I ask.",
  );
  return message + "\n\n" + guidance.join("\n");
}
