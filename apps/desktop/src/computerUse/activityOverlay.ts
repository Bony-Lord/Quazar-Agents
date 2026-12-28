import type { ComputerUseAppearance } from "@t3tools/contracts";

export type ActivityPhase = "prepare" | "active" | "waiting" | "done" | "stopped";

const en = {
  choose: "Share one window with the local preview",
  cancel: "Cancel",
  prepare: "Control starts shortly",
  active: "Agent controlling your computer",
  waiting: "Waiting for the next action",
  done: "Computer control finished",
  stopped: "Computer control paused",
  stop: "Pause",
  quiet:
    "Do Not Disturb is on. Only passive window reading is allowed. Wait for the user in chat. Do not retry, open prompts or use other input tools.",
  paused: "Computer control is paused. Resume it in Quazar Agents.",
  unavailable: "Esc is in use by another app. Computer control did not start.",
  failed: "The warning could not be displayed. Computer control did not start.",
};
const ru: typeof en = {
  choose: "Выберите окно для локального просмотра",
  cancel: "Отмена",
  prepare: "Агент начнёт управление",
  active: "Агент управляет компьютером",
  waiting: "Ожидание следующего действия",
  done: "Управление завершено",
  stopped: "Управление на паузе",
  stop: "Пауза",
  quiet:
    "Включён режим «Не беспокоить». Можно только читать окна без активации. Дождись ответа в чате. Не повторяй действие, не вызывай диалоги и не используй другие средства ввода.",
  paused: "Управление на паузе. Снимите паузу в Quazar Agents.",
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

// The only input to this view is a fixed phase and an optional action category.
// Animate narrow strips and the icon. The transparent area over the workspace
// stays empty, with no full-screen blur, canvas, timer or cursor tracking.
export type ActivityAction = "pointer" | "keyboard" | "inspect" | "scroll" | "other";

export function activityAction(value: unknown): ActivityAction {
  switch (value) {
    case "pointer":
    case "keyboard":
    case "inspect":
    case "scroll":
      return value;
    default:
      return "other";
  }
}

const edges = ["top", "right", "bottom", "left"]
  .map((side) => `<div class="rail ${side}"><i></i></div>`)
  .join("");

export const activityOverlayHtml = `<!doctype html><meta charset="utf-8"><style>
  *{box-sizing:border-box}
  body{margin:0;overflow:hidden;background:transparent;pointer-events:none;user-select:none;
    --ice:#6bf6ff;--glow:#9570ff;--haze:#444bff54;
    font:600 13px/1.3 "Segoe UI",system-ui,sans-serif}
  body[data-phase=prepare]{--ice:#ffed93;--glow:#ff9a51;--haze:#ff984453}
  body[data-phase=waiting]{--ice:#c3bfff;--glow:#9584ec;--haze:#7362d125}
  body[data-phase=stopped]{--ice:#ffafc5;--glow:#fc6c9e;--haze:#fe6e9a47}
  body[data-phase=done]{--ice:#9fffd2;--glow:#34dba9;--haze:#37f8b039}
  .frame{position:fixed;inset:0;box-shadow:inset 0 0 0 2px var(--glow),inset 0 0 18px var(--haze)}
  .rail{position:fixed;overflow:hidden;--axis:90deg;--move:driftX;--w:38%;--h:2px;--x:100%;--y:50%}
  .top,.bottom{left:0;right:0;height:18px}
  .left,.right{top:0;bottom:0;width:18px;--inward:270deg;--axis:180deg;--move:driftY;--w:2px;--h:38%;--x:50%;--y:100%}
  .top,.left{top:0;left:0}
  .bottom,.right{right:0;bottom:0}
  .bottom,.left{transform:rotate(180deg)}
  .rail::before{content:"";position:absolute;inset:0;
    background:linear-gradient(var(--axis),var(--ice),transparent 16%,transparent 84%,var(--ice));
    mask-image:linear-gradient(var(--inward,180deg),#000 0 2px,#0005 3px,transparent)}
  .rail i{position:absolute;width:var(--w);height:var(--h);left:0;top:0;
    background:linear-gradient(var(--axis),transparent,var(--glow) 25%,var(--ice) 85%,white);
    box-shadow:0 0 10px var(--ice);animation:var(--move) 4.2s linear infinite}
  .right i,.left i{left:auto;right:0;animation-delay:-2.1s}
  .rail i::after{content:"";position:absolute;left:var(--x);top:var(--y);width:10px;height:10px;
    transform:translate(-50%,-50%) rotate(45deg);background:white;box-shadow:0 0 8px 3px var(--ice),0 0 17px 7px var(--glow)}
  @keyframes driftX{from{transform:translateX(-105%)}to{transform:translateX(270%)}}
  @keyframes driftY{from{transform:translateY(-105%)}to{transform:translateY(270%)}}
  .corner{position:fixed;width:74px;height:74px;
    border-radius:0 0 100% 0;background:radial-gradient(ellipse at 0 0,var(--haze),transparent 70%)}
  .corner::before{content:"";position:absolute;inset:5px 25px 25px 5px;
    border:2px solid var(--ice);border-right:0;border-bottom:0;border-radius:12px 0 0;
    mask-image:radial-gradient(ellipse at 0 0,black 30%,transparent 72%)}
  .corner::after{content:"";position:absolute;left:10px;top:10px;width:11px;height:11px;background:var(--ice);
    clip-path:polygon(50% 0,62% 38%,100% 50%,62% 62%,50% 100%,38% 62%,0 50%,38% 38%);
    animation:twinkle 2.4s ease-in-out infinite alternate}
  .nw{left:0;top:0}.ne{right:0;top:0;transform:rotate(90deg)}
  .se{right:0;bottom:0;transform:rotate(180deg)}.sw{bottom:0;left:0;transform:rotate(270deg)}
  @keyframes twinkle{to{opacity:.55;transform:scale(.62) rotate(45deg)}}
  .status{position:fixed;top:12px;left:50%;transform:translateX(-50%);max-width:calc(100% - 32px);
    display:flex;align-items:center;width:max-content;gap:11px;padding:6px 13px 6px 8px;
    color:#f8faff;border-radius:28px;border:1px solid transparent;
    background:radial-gradient(ellipse 75px 48px at 23px 50%,var(--haze),transparent) padding-box,
      linear-gradient(110deg,#161831,#111222 62%,#1d1b32) padding-box,
      linear-gradient(115deg,var(--ice),#565778 34%,#484564 62%,var(--glow)) border-box;
    box-shadow:0 6px 22px #09092155,0 1px 14px var(--haze)}
  .core{flex:none;position:relative;width:32px;height:32px;display:grid;place-items:center;
    border-radius:50%;background:radial-gradient(ellipse at 68% 28%,#323761,#101029 72%);
    box-shadow:inset 0 0 0 1px #ffffff28,0 0 11px var(--haze)}
  .orbit{position:absolute;inset:-1px;border-radius:50%;
    background:conic-gradient(transparent 8%,var(--glow) 32%,var(--ice) 48%,transparent 49% 70%,var(--glow),white 98%,transparent);
    mask:radial-gradient(farthest-side,transparent calc(100% - 2px),#000 calc(100% - 1px));
    animation:orbit 2.5s linear infinite}
  @keyframes orbit{to{transform:rotate(360deg)}}
  .core svg{width:18px;height:18px;fill:none;stroke:var(--ice);stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
  .core path{display:none}
  [data-phase=prepare] .start,[data-phase=stopped] .pause,[data-phase=done] .check,
  [data-phase=waiting] .wait,[data-phase=active][data-action=other] .spark,
  [data-phase=active][data-action=pointer] .pointer,[data-phase=active][data-action=keyboard] .keyboard,
  [data-phase=active][data-action=inspect] .inspect,[data-phase=active][data-action=scroll] .scroll{display:block}
  .pulse{height:20px;display:flex;align-items:center;gap:2px;flex:none}
  .pulse i{width:2px;height:16px;border-radius:3px;background:var(--ice);transform:scaleY(.28)}
  .pulse i:nth-child(2n){background:var(--glow)}
  .pulse i:nth-child(2){animation-delay:-.4s}.pulse i:nth-child(3){animation-delay:-.65s}
  .pulse i:nth-child(4){animation-delay:-.25s}.pulse i:nth-child(5){animation-delay:-.6s}
  [data-phase=active] .pulse i{animation-name:bars;animation-duration:.78s;animation-iteration-count:infinite;animation-direction:alternate}
  @keyframes bars{0%{transform:scaleY(.28)}50%{transform:scaleY(.66)}75%{transform:scaleY(.39)}100%{transform:scaleY(1)}}
  .shortcut{display:flex;align-items:center;gap:6px;color:#dcdeef;font-weight:500;font-size:12px;
    padding-left:11px;border-left:1px solid #ffffff2d}
  kbd{font:600 11px/1.65 system-ui;color:#fff;background:#ffffff0d;border:1px solid #ffffff44;
    border-bottom-width:2px;border-radius:5px;padding:0 5px}
  [data-phase=prepare] .rail i{animation-duration:.65s;animation-delay:0s;animation-iteration-count:1}
  [data-phase=prepare] .core{animation:launch .65s ease-out both}
  @keyframes launch{from{transform:scale(.75)}60%{transform:scale(1.09)}to{transform:scale(1)}}
  [data-phase=waiting] .rail i{display:none}
  [data-phase=waiting] .orbit{animation-duration:7s}
  [data-phase=waiting] .frame{box-shadow:inset 0 0 0 1px var(--glow)}
  body:is([data-phase=done],[data-phase=stopped]) :is(.shortcut,.pulse,.rail i){display:none}
  body:is([data-phase=done],[data-phase=stopped]) .orbit{animation:none}
  body:is([data-phase=done],[data-phase=stopped]) .frame{animation:exit .36s ease-out both}
  body:is([data-phase=done],[data-phase=stopped]) .status{animation:exit .2s .68s ease-out forwards}
  @keyframes exit{to{opacity:0}}
  body[data-mode=space] .core::before{content:"";position:absolute;inset:9px -5px;
    border:1px solid var(--ice);border-top-color:transparent;border-radius:50%;
    transform:rotate(-30deg);box-shadow:0 2px 3px -2px var(--ice)}
  body[data-mode=space] .rail i::before{content:"";position:absolute;left:var(--x);top:var(--y);
    width:2px;height:2px;border-radius:100%;background:white;
    box-shadow:-12px 8px white,-37px 5px var(--ice),-63px 10px #ffffff94,-77px 6px var(--ice),-115px 13px #ffffff96,-121px 5px white}
  body[data-mode=space] :is(.right,.left) i::before{transform:rotate(90deg)}
  body:not([data-mode=space]){--paper:#17191e;--ink:#f7f8fb;--edge:#ffffff26;--ice:var(--accent)}
  body[data-mode=light]{--paper:#fff;--ink:#18191c;--edge:#0002}
  body:not([data-mode=space]) :is(.rail,.corner,.orbit,.pulse){display:none}
  body:not([data-mode=space]) .frame{box-shadow:inset 0 0 0 2px var(--accent),inset 0 0 0 3px #0003}
  body:not([data-mode=space]) .status{color:var(--ink);background:var(--paper);border-color:var(--edge);
    border-radius:10px;gap:8px;padding:6px 10px;box-shadow:0 2px 8px #0002;font-size:12px;font-weight:500}
  body:not([data-mode=space]) .core{width:18px;height:18px;background:none;animation:none;box-shadow:none;
    --ice:color-mix(in srgb,var(--accent) 70%,var(--ink))}
  body:not([data-mode=space]) .shortcut{color:var(--ink);border-color:var(--edge);padding-left:8px}
  body:not([data-mode=space]) kbd{color:inherit;border:1px solid var(--edge);background:none}
  body[data-motion=still] *,body[data-motion=still] *::after{animation:none!important}
  body[data-motion=still] .rail i,body[data-motion=still]:is([data-phase=done],[data-phase=stopped]) .frame{display:none}
  @media(max-width:440px){.status{font-size:12px;gap:8px;top:8px}.action,.pulse{display:none}.shortcut{padding-left:8px}}
  @media(max-width:300px){.core,.corner{display:none}.status{border-radius:16px;padding:8px}}
  @media(prefers-reduced-motion:reduce){*,*::after{animation:none!important;transition:none!important}
    .rail i{display:none}body:is([data-phase=done],[data-phase=stopped]) .frame{display:none}}
  @media(forced-colors:active){.status{color:CanvasText;background:Canvas;border-color:CanvasText}
    .rail,.corner,.pulse,.orbit{display:none}.frame{border:3px solid Highlight}.core svg{stroke:CanvasText}}
</style>
<div class="frame" aria-hidden="true">${edges}<i class="corner nw"></i><i class="corner ne"></i><i class="corner se"></i><i class="corner sw"></i></div>
<div class="status" role="status">
  <span class="core" aria-hidden="true"><i class="orbit"></i>
    <svg viewBox="0 0 24 24">
      <path class="start" d="M12 4v8l5 3M5 5a10 10 0 1 0 14 0"/>
      <path class="pointer" d="M4 3l6 17 2.5-7.5L20 10zM13 13l7 7"/>
      <path class="keyboard" d="M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2zM6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M8 15h8"/>
      <path class="inspect" d="M1 12Q12 -3 23 12Q12 27 1 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0"/>
      <path class="scroll" d="M7 8l5-5 5 5M7 16l5 5 5-5M12 4v16"/>
      <path class="spark" d="M12 2Q13 11 22 12Q13 13 12 22Q11 13 2 12Q11 11 12 2Z" fill="currentColor"/>
      <path class="wait" d="M5 12h1m5 0h1m5 0h1" stroke-width="3"/>
      <path class="pause" d="M8 6v12M16 6v12" stroke-width="3.5"/>
      <path class="check" d="M4 12l5 5L20 6" stroke-width="2.8"/>
    </svg>
  </span>
  <span class="label"></span>
  <span class="pulse" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
  <span class="shortcut"><kbd>Esc</kbd><span class="action"></span></span>
</div>`;

export function activityOverlayUpdate(
  phase: ActivityPhase,
  action: ActivityAction = "other",
  appearance: ComputerUseAppearance = { mode: "dark", accent: "#b3b3b3" },
  motion = true,
) {
  return `document.documentElement.lang=${JSON.stringify(copy === ru ? "ru" : "en")};
    document.body.dataset.mode=${JSON.stringify(appearance.mode)};
    document.body.dataset.motion=${JSON.stringify(motion ? "enabled" : "still")};
    document.body.style.setProperty("--accent", ${JSON.stringify(appearance.accent)});
    document.body.dataset.phase=${JSON.stringify(phase)};
    document.body.dataset.action=${JSON.stringify(activityAction(action))};
    document.querySelector('.label').textContent=${JSON.stringify(copy[phase])};
    document.querySelector('.action').textContent=${JSON.stringify(copy.stop)};`;
}
