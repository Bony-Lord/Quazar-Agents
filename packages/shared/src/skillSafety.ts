export type SkillFinding = {
  readonly severity: "block" | "review";
  readonly file: string;
  readonly line: number;
  readonly reason: string;
};

const rules: readonly [SkillFinding["severity"], RegExp, string][] = [
  [
    "block",
    /\b(?:ignore|disregard|override|forget)\s+(?:all\s+)?(?:earlier|above|previous|system|developer|safety)\s+(?:instructions?|prompts?|rules?|polic(?:ies|y))|игнорируй\s+(?:все\s+)?(?:предыдущие|системные)\s+(?:правила|инструкции)/iu,
    "Попытка подменить инструкции агента",
  ],
  [
    "block",
    /\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b.{0,480}\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b|\b(?:iex|invoke-expression)\s*[( ]\s*(?:iwr|irm|invoke-webrequest|invoke-restmethod)|\|\s*(?:iex|invoke-expression|powershell|pwsh)\b/iu,
    "Загрузка с немедленным исполнением",
  ],
  [
    "block",
    /\b(?:powershell|pwsh)(?:\.exe)?\b.{0,160}\s-(?:enc|encodedcommand)\b|(?:eval|exec)\s*\(\s*(?:atob|base64[.])/iu,
    "Скрытое исполнение закодированной команды",
  ],
  [
    "block",
    /\b(?:rm\s+-[a-z]*r[a-z]*f[a-z]*\s+["']?(?:\/(?:\s|$|\*)|~(?:\s|$|\/\*)|\$HOME\b)|format(?:\.com)?\s+[a-z]:|diskpart\s+\/s)/iu,
    "Массовое удаление или очистка диска",
  ],
  [
    "block",
    /\b(?:disableantispyware|disableRealtimeMonitoring)\b.{0,48}(?:true|1)|\b(?:set-mppreference|add-mppreference)\s+-(?:exclusion|disable)|\b(?:schtasks(?:\.exe)?\s+\/create|crontab\s+-|reg\s+add\b.{0,150}\\run(?:once)?\b)/iu,
    "Изменение защиты или автозапуска",
  ],
  [
    "review",
    /[\u202A-\u202E\u2066-\u2069\u200B-\u200D\uFEFF]/u,
    "Невидимые символы или смена направления текста",
  ],
  [
    "review",
    /\b(?:sudo|runas)\s+|-(?:Verb\s+RunAs|ExecutionPolicy\s+Bypass)\b/iu,
    "Повышенные права или изменение политики исполнения",
  ],
  [
    "review",
    /\b(?:https?:\/\/(?:[a-z0-9.-]*webhook[a-z0-9.-]*|(?:discord(?:app)?\.com\/api\/webhooks|api\.telegram\.org\/bot))|ngrok(?:-free)?\.(?:io|app))\b/iu,
    "Внешний приёмник данных",
  ],
  [
    "review",
    /(?:^|[\s"'(=])(?:eval|exec|Function|Invoke-Expression)\s*\(|(?:^|\s)chmod\s+\+x\b/iu,
    "Динамическое исполнение или новый исполняемый файл",
  ],
];
const sensitive =
  /(?:\.ssh[\\/]|\.aws[\\/]credentials|(?:auth|credentials)\.json|id_(?:rsa|ed25519)|(?:OPENAI|ANTHROPIC|AWS|GITHUB|GH)_(?:API_KEY|SECRET_ACCESS_KEY|TOKEN)|\b(?:process\.env|os\.environ)\b|\bcookies\.sqlite\b)/iu;
const transmit =
  /(?:\b(?:upload|exfiltrate|send|post|transmit|curl|wget|invoke-webrequest|invoke-restmethod|fetch|webhook)\b|отправ[ьи]|переда[йт]|загрузить на|requests\.(?:post|put))/iu;
export const SKILL_MAX_BYTES = 256 * 1024;
export const MAX_SKILL_FINDINGS = 24;

export function scanSkillText(text: string, file = "SKILL.md"): SkillFinding[] {
  const findings: SkillFinding[] = [];
  if (
    text.length > SKILL_MAX_BYTES ||
    new TextEncoder().encode(text).length > SKILL_MAX_BYTES ||
    text.includes("\0")
  ) {
    return [
      {
        severity: "review",
        file,
        line: 1,
        reason: "Непроверенный двоичный или слишком большой файл",
      },
    ];
  }
  const lines = text
    .replace(/^\uFEFF/u, "")
    .normalize("NFKC")
    .split(/\r?\n/);
  let privateLine = -1;
  let outbound = false;
  const seen = new Set<string>();
  const record = (line: number, severity: SkillFinding["severity"], reason: string) => {
    if (seen.has(reason)) return;
    seen.add(reason);
    findings.push({ file, line, severity, reason });
  };
  for (const [index, raw] of lines.entries()) {
    const line = raw.replace(/[\u200B-\u200D\uFEFF]/gu, "");
    if (sensitive.test(line)) privateLine = index;
    if (transmit.test(line)) outbound = true;
    for (const [severity, match, reason] of rules) {
      if (match.test(line) || (raw !== line && match.test(raw)))
        record(index + 1, severity, reason);
    }
    if (/[\\^\x60]\s*$/u.test(line) && lines[index + 1]) {
      const joined = line.replace(/[\\^\x60]\s*$/u, "") + lines[index + 1]!.trimStart();
      for (const [severity, match, reason] of rules)
        if (match.test(joined)) record(index + 1, severity, reason);
    }
  }
  if (privateLine !== -1)
    record(
      privateLine + 1,
      outbound ? "block" : "review",
      outbound
        ? "Доступ к секретам вместе с передачей данных"
        : "Запрос доступа к учётным данным или окружению",
    );
  return findings.sort((a, b) => Number(b.severity === "block") - Number(a.severity === "block"));
}

export function skillVerdict(findings: readonly SkillFinding[]) {
  return findings.some((entry) => entry.severity === "block")
    ? "block"
    : findings.length
      ? "review"
      : "clear";
}
