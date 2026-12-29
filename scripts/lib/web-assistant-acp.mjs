import * as NodeCrypto from "node:crypto";
import * as NodeReadline from "node:readline";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { resolveWebSite, runConfiguredWebAssistant, sites } from "./web-assistant-runner.mjs";
import { readWebSites } from "./web-assistant-sites.mjs";
import { webModels, webRoot } from "./web-assistant-layout.mjs";
import { desktopWebRequest } from "./web-assistant-desktop.mjs";
import { openWebStudio } from "./web-assistant-studio.mjs";
import { repairWebAssistant } from "./web-assistant-repair.mjs";
import { delegate } from "./economical-router.mjs";
import { readWebIssue, recordWebIssue, resolveWebIssue } from "./web-assistant-issues.mjs";

const embedded = Boolean(process.env.QAGENTS_WEB_AI_PIPE && process.env.QAGENTS_WEB_AI_TOKEN);
const plainGateway =
  (process.env.QAGENTS_CHAT_PROVIDER ?? process.env.MT_CHAT_PROVIDER) === "omniroute";
const gatewayConfigPath = NodePath.join(
  NodeOS.homedir(),
  ".qagents",
  "tools",
  "workspace",
  "opencode-omniroute.json",
);
const definitions = plainGateway
  ? Object.fromEntries(
      Object.entries(
        JSON.parse(await NodeFSP.readFile(gatewayConfigPath, "utf8")).provider.omniroute.models,
      ).map(([id, model]) => [`omniroute/${id}`, { name: model.name ?? id }]),
    )
  : sites;
async function catalog() {
  return plainGateway
    ? Object.entries(definitions).map(([modelId, site]) => ({
        modelId,
        name: site.name,
        site: modelId,
      }))
    : webModels({ ...sites, ...(await readWebSites()) });
}
async function sessionModels(session) {
  const entries = await catalog();
  return {
    currentModelId: session.modelId ?? session.site,
    availableModels: entries.map(({ modelId, name }) => ({ modelId, name })),
  };
}
const sessions = new Map();
const write = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");

function userMessage(block) {
  const text = block?.type === "text" && typeof block.text === "string" ? block.text : "";
  const request =
    /^<t3_code_instructions>[\s\S]*?<\/t3_code_instructions>\s*<user_request>\n([\s\S]*?)\n<\/user_request>$/.exec(
      text,
    )?.[1] ?? text;
  return request.replace(/^\s*<((?:qagents|mt)_work_profile)\b[^>]*>[\s\S]*?<\/\1>\s*/i, "");
}

async function withPromptAttachments(blocks, signal, run) {
  if (blocks.length === 0) return run([]);
  const folder = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "qagents-web-attachments-"));
  const paths = [];
  try {
    for (const block of blocks) {
      signal.throwIfAborted();
      const url = URL.parse(block.uri);
      if (!url || url.protocol !== "file:" || url.host || url.search || url.hash)
        throw Error("Для веб-чата доступны только файлы, прикреплённые в Quazar Agents.");
      const source = NodeURL.fileURLToPath(url);
      const stat = await NodeFSP.lstat(source);
      if (!stat.isFile() || stat.size !== block.size)
        throw Error("Файл вложения изменился или недоступен. Прикрепите его снова.");
      const name = block.name.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "_").replace(/[. ]+$/u, "");
      const filename = NodePath.join(
        folder,
        paths.length + 1 + "-" + (name.slice(-120) || "attachment"),
      );
      paths.push(filename);
      await NodeFSP.copyFile(source, filename);
    }
    return await run(paths);
  } finally {
    await Promise.all(paths.map((file) => NodeFSP.unlink(file).catch(() => {})));
    await NodeFSP.rmdir(folder);
  }
}

const sessionsRoot = NodePath.join(webRoot, "sessions");
const issuesRoot = NodePath.dirname(sessionsRoot);
const notify = (sessionId, text) =>
  write({
    method: "session/update",
    params: {
      sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    },
  });
async function saveSession(sessionId, session) {
  await NodeFSP.mkdir(sessionsRoot, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(sessionsRoot, sessionId + ".json"),
    JSON.stringify({
      site: session.site,
      modelId: session.modelId,
      model: session.model,
      reasoning: session.reasoning,
      previous: session.previous,
      cwd: session.cwd,
      conversationUrl: session.conversationUrl,
    }),
  );
}

async function dispatch({ method, params = {} }) {
  if (method === "initialize") {
    return {
      protocolVersion: 1,
      agentInfo: { name: "qagents-web-ai", version: "1" },
      agentCapabilities: {
        loadSession: true,
        ...(!plainGateway ? { promptCapabilities: { embeddedContext: true, image: true } } : {}),
      },
      authMethods: [],
    };
  }
  if (method === "session/new") {
    const sessionId = NodeCrypto.randomUUID();
    const models = await catalog();
    const selected =
      models.find((entry) => entry.modelId === (process.env.QAGENTS_WEB_AI_DEFAULT ?? "chatgpt")) ??
      models[0];
    if (!selected) throw Error("Нет доступных моделей.");
    const session = {
      site: selected.site,
      modelId: selected.modelId,
      model: selected.model,
      reasoning: selected.reasoning,
      previous: "",
      cwd: params.cwd,
      active: null,
    };
    sessions.set(sessionId, session);
    await saveSession(sessionId, session);
    return { sessionId, models: await sessionModels(session) };
  }
  const { sessionId } = params;
  if (method === "session/load") {
    if (!/^[\da-f-]{36}$/.test(sessionId)) throw Error("Некорректный ID веб-чата.");
    const saved = JSON.parse(
      await NodeFSP.readFile(NodePath.join(sessionsRoot, sessionId + ".json"), "utf8"),
    );
    if (plainGateway) {
      if (!Object.hasOwn(definitions, saved.site)) throw Error("Модель чата недоступна.");
    } else await resolveWebSite(saved.site);
    sessions.set(sessionId, { ...saved, cwd: params.cwd ?? saved.cwd, active: null });
    return { models: await sessionModels(saved) };
  }
  const session = sessions.get(sessionId);
  if (!session) throw Error("Веб-сессия недоступна. Открой новый веб-чат.");
  if (method === "session/set_model") {
    const selected = (await catalog()).find((entry) => entry.modelId === params.modelId);
    if (session.active || !selected) throw Error("Веб-модель недоступна.");
    if (session.site !== selected.site) {
      session.previous = "";
      session.conversationUrl = undefined;
    }
    session.site = selected.site;
    session.modelId = selected.modelId;
    session.model = selected.model;
    session.reasoning = selected.reasoning;
    await saveSession(sessionId, session);
    return {};
  }
  if (method === "session/cancel") {
    session.active?.abort();
    return {};
  }
  if (method !== "session/prompt") throw Error(`Метод ACP недоступен: ${method}`);
  if (session.active) throw Error("Предыдущий веб-запрос ещё выполняется.");
  const text = (params.prompt ?? [])
    .filter((block) => block.type === "text")
    .map(userMessage)
    .join("\n");
  const files = (params.prompt ?? []).filter((block) => block.type === "resource_link");
  if (
    (params.prompt ?? []).some((block) => block.type !== "text" && block.type !== "resource_link")
  )
    throw Error("Обновите Quazar Agents и прикрепите файл заново для отправки в веб-чат.");
  if (plainGateway && files.length > 0) throw Error("Этот шлюз принимает только текст.");
  if (files.length === 0 && /\[Attached [^\r\n]+ is saved at: [^\r\n]+\]/u.test(text))
    throw Error(
      "Для отправки вложений в веб-чат обновите Quazar Agents и прикрепите файлы заново.",
    );
  if (!text.trim() && files.length === 0) throw Error("Введите запрос или прикрепите файл.");
  const controller = new AbortController();
  session.active = controller;
  try {
    const config = plainGateway ? definitions[session.site] : await resolveWebSite(session.site);
    if (!plainGateway && files.length === 0 && /^@(web|layout|models)$/iu.test(text.trim())) {
      const command = text.trim().toLowerCase();
      if (command !== "@models") {
        notify(
          sessionId,
          "Открываю вкладку сайта. После входа или разметки закройте её, чтобы продолжить.\n\n",
        );
        if (embedded)
          await desktopWebRequest(
            {
              site: session.site,
              mode: command === "@layout" ? "layout" : "open",
              conversationUrl: session.conversationUrl,
            },
            controller.signal,
          );
        else
          await openWebStudio(session.site, {
            expanded: command === "@layout",
            conversationUrl: session.conversationUrl,
            signal: controller.signal,
          });
      }
      if (embedded && command === "@models")
        await desktopWebRequest({ site: session.site, mode: "discover" }, controller.signal);
      const models = (await catalog()).filter(
        (entry) => entry.site === session.site && entry.model,
      );
      notify(
        sessionId,
        models.length
          ? "Модели сайта\n" + models.map((entry) => "• " + entry.model).join("\n")
          : "Список моделей пока не размечен. Используйте @layout для настройки.",
      );
      return { stopReason: "end_turn" };
    }
    const pendingIssue = plainGateway ? null : await readWebIssue(issuesRoot, session.site);
    if (pendingIssue?.status === "open") {
      notify(
        sessionId,
        `Напоминание: проблема ${config.name} ещё не подтверждена как исправленная. ${pendingIssue.reason}\n\n`,
      );
    }
    const requestRepair = /^\s*@ass?istant\b/i.test(text);
    if (requestRepair && !plainGateway) {
      await recordWebIssue(issuesRoot, session.site, { stage: "reported", reason: text });
      notify(sessionId, "Помощник проверяет адаптер и результат веб-чата…\n\n");
      const repaired = await repairWebAssistant({
        site: session.site,
        cwd: session.cwd,
        report: text,
        signal: controller.signal,
      });
      notify(sessionId, repaired.reply || "Проверка помощника завершена.");
      return { stopReason: "end_turn" };
    }
    const input =
      !session.conversationUrl && session.previous && text.length + session.previous.length < 23_000
        ? `${session.previous}\n\nТекущий запрос:\n${text}`
        : text;
    const result = plainGateway
      ? await delegate(
          { domain: "draft", input, route: `configured/${session.site}` },
          (url, options) =>
            fetch(url, {
              ...options,
              signal: AbortSignal.any([controller.signal, options.signal]),
            }),
        ).then(
          (reply) => ({ status: "completed", answer: reply.text }),
          (error) => ({ status: "needs_help", stage: "provider", reason: error.message }),
        )
      : await withPromptAttachments(files, controller.signal, (attachments) =>
          embedded
            ? desktopWebRequest(
                {
                  mode: "turn",
                  site: session.site,
                  input,
                  model: session.model,
                  reasoning: session.reasoning,
                  conversationUrl: session.conversationUrl,
                  attachments,
                },
                controller.signal,
              )
            : runConfiguredWebAssistant(session.site, input, {
                signal: controller.signal,
                model: session.model,
                conversationUrl: session.conversationUrl,
                attachments,
              }),
        ).catch((error) => ({
          status: "needs_help",
          mapped: embedded,
          stage: "setup",
          reason: error.message,
        }));
    const diagnosticRoot = NodePath.join(
      webRoot,
      plainGateway
        ? `gateway-${NodeCrypto.createHash("sha256").update(session.site).digest("hex").slice(0, 20)}`
        : session.site,
    );
    await NodeFSP.mkdir(diagnosticRoot, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(diagnosticRoot, "last-result.json"),
      JSON.stringify(
        {
          at: new Date().toISOString(),
          site: session.site,
          status: result.status,
          stage: result.stage,
          reason: result.reason,
          submitMayHaveHappened: result.submitMayHaveHappened,
          attachmentTransferMayHaveStarted: result.attachmentTransferMayHaveStarted,
          files: files.length,
          inputChars: input.length,
        },
        null,
        2,
      ),
    );
    if (controller.signal.aborted) return { stopReason: "cancelled" };
    const answer =
      result.status === "completed"
        ? result.answer
        : `Чат ${config.name} остановился на этапе ${result.stage}. ${result.reason}${result.submitMayHaveHappened ? " Запрос мог быть отправлен. Проверь чат на сайте перед повтором." : result.attachmentTransferMayHaveStarted ? " Сайт мог начать загрузку вложений." : ""}`;
    notify(sessionId, result.siteError ? answer + "\n\n" + result.siteError : answer);
    if (result.status === "completed") {
      if (!plainGateway) await resolveWebIssue(issuesRoot, session.site);
      session.conversationUrl = result.conversationUrl;
      session.previous = `Последний запрос: ${text.slice(-3500)}\nПоследний ответ: ${answer.slice(-3500)}`;
      await saveSession(sessionId, session);
    } else if (!plainGateway && !controller.signal.aborted) {
      await recordWebIssue(issuesRoot, session.site, result);
      if (result.mapped) {
        notify(
          sessionId,
          "\n\nОткройте @web для проверки входа или @layout для исправления разметки.",
        );
        return { stopReason: "end_turn" };
      }
      if (
        result.submitMayHaveHappened ||
        result.attachmentTransferMayHaveStarted ||
        files.length > 0
      )
        return { stopReason: "end_turn" };
      if (result.stage === "challenge") {
        notify(
          sessionId,
          "\n\nПрепятствие сохранено. Заверши вход или CAPTCHA на сайте; при следующем использовании я напомню о нерешённой проблеме.",
        );
        return { stopReason: "end_turn" };
      }
      const lastRepairPath = NodePath.join(diagnosticRoot, "last-auto-repair.json");
      const lastRepair = await NodeFSP.readFile(lastRepairPath, "utf8").then(JSON.parse, () => ({
        at: 0,
      }));
      if (Date.now() - lastRepair.at >= 600_000) {
        await NodeFSP.writeFile(lastRepairPath, JSON.stringify({ at: Date.now() }));
        notify(sessionId, "\n\nПередаю диагностику выбранному помощнику…\n\n");
        const repair = await repairWebAssistant({
          site: session.site,
          cwd: session.cwd,
          signal: controller.signal,
        });
        notify(sessionId, repair.reply || "Помощник завершил проверку адаптера.");
      } else {
        notify(
          sessionId,
          "\n\nДиагностика сохранена. Для повторной проверки отправь @assistant с описанием проблемы.",
        );
      }
    }
    return { stopReason: "end_turn" };
  } catch (error) {
    if (controller.signal.aborted) return { stopReason: "cancelled" };
    throw error;
  } finally {
    session.active = null;
  }
}

const input = NodeReadline.createInterface({ input: process.stdin });
input.on("line", (line) => {
  let frame;
  try {
    frame = JSON.parse(line);
  } catch {
    return;
  }
  if (!frame || typeof frame.method !== "string") return;
  void dispatch(frame).then(
    (result) => {
      if (frame.id !== undefined) write({ id: frame.id, result });
    },
    (error) => {
      if (frame.id !== undefined)
        write({ id: frame.id, error: { code: -32603, message: error.message } });
    },
  );
});
input.on("close", () => {
  for (const session of sessions.values()) session.active?.abort();
});
