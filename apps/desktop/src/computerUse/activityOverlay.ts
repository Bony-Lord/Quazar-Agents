export type ActivityPhase = "prepare" | "active" | "waiting" | "done" | "stopped";

const en = {
  prepare: "Control starts shortly",
  active: "Agent controlling your computer",
  waiting: "Waiting for the next action",
  done: "Computer control finished",
  stopped: "Computer control paused",
  stop: "Pause",
  paused: "Computer control is paused. Resume it in MT Code.",
  unavailable: "Esc is in use by another app. Computer control did not start.",
  failed: "The warning could not be displayed. Computer control did not start.",
};
const ru: typeof en = {
  prepare: "Агент начнёт управление",
  active: "Агент управляет компьютером",
  waiting: "Ожидание следующего действия",
  done: "Управление завершено",
  stopped: "Управление на паузе",
  stop: "Пауза",
  paused: "Управление на паузе. Снимите паузу в MT Code.",
  unavailable: "Esc занят другим приложением. Управление не началось.",
  failed: "Не удалось показать предупреждение. Управление не началось.",
};

let copy = en;
export function setActivityLanguage(language: string) {
  copy = /^ru(?:-|$)/i.test(language) ? ru : en;
}

export function activityCopy() {
  return copy;
}

// A transparent, non-interactive window. Do not include an app title, a tool
// argument or captured content in this surface, even on secondary displays.
export const activityOverlayHtml = `<!doctype html><meta charset="utf-8"><style>
  body{margin:0;overflow:hidden;background:transparent;--accent:#c4b5fd;font:500 13px/1.36 system-ui,sans-serif}
  body[data-phase=prepare]{--accent:#fde68a}
  body[data-phase=waiting]{--accent:#b4ceff}
  body[data-phase=done]{--accent:#86efac}
  body[data-phase=stopped]{--accent:#fda4af}
  .frame{position:fixed;inset:0;box-shadow:inset 0 0 0 2px var(--accent),inset 0 0 18px #9562ff66;transition:opacity .28s}
  .status{position:fixed;top:10px;left:50%;transform:translateX(-50%);width:max-content;max-width:calc(100% - 44px);display:flex;align-items:center;gap:10px;padding:7px 12px;color:#fafaff;background:#171726f7;border:1px solid #ffffff38;border-radius:14px;box-shadow:0 4px 16px #0f102335}
  .status::before{content:"";flex:none;width:8px;height:8px;border-radius:50%;background:var(--accent);box-shadow:0 0 10px var(--accent)}
  .shortcut{display:flex;align-items:center;gap:6px;color:#d4d4e4;font-size:12px}
  kbd{font:600 11px/1.5 system-ui;border:1px solid #ffffff44;border-bottom-width:2px;border-radius:5px;padding:0 5px}
  body:is([data-phase=done],[data-phase=stopped]) .frame{opacity:0}
  body:is([data-phase=done],[data-phase=stopped]) .shortcut{display:none}
  @media(prefers-reduced-motion:reduce){.frame{transition:none}}
  @media(max-width:380px){.action{display:none}.status{font-size:12px}}
</style><div class="frame"></div><div class="status" role="status"><span class="label"></span><span class="shortcut"><kbd>Esc</kbd><span class="action"></span></span></div>`;

export function activityOverlayUpdate(phase: ActivityPhase) {
  return `document.documentElement.lang=${JSON.stringify(copy === ru ? "ru" : "en")};
    document.body.dataset.phase=${JSON.stringify(phase)};
    document.querySelector('.label').textContent=${JSON.stringify(copy[phase])};
    document.querySelector('.action').textContent=${JSON.stringify(copy.stop)};`;
}
