// @effect-diagnostics nodeBuiltinImport:off -- Local desktop IPC. A child can request a turn, never a CDP command.
import * as NodeCrypto from "node:crypto";
import * as NodeNet from "node:net";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { app } from "electron";
import { isWebChatInstance } from "@t3tools/contracts";
import { registerWebChatEndpoint, webChatDirectory } from "./endpoint.ts";
import { runWebChat } from "./launchWebChat.ts";

interface Request {
  profileId: string;
  token: string;
  site: string;
  mode: "open" | "layout" | "turn" | "discover";
  input?: string;
  conversationUrl?: string;
  model?: string;
  reasoning?: string;
  attachments?: string[];
}
function decode(raw: string, secret: string): Request {
  const request: Request = JSON.parse(raw);
  if (
    !request ||
    !isWebChatInstance(request.profileId) ||
    typeof request.token !== "string" ||
    !/^[0-9a-f]{64}$/u.test(request.token) ||
    !NodeCrypto.timingSafeEqual(
      Buffer.from(request.token, "hex"),
      NodeCrypto.createHmac("sha256", secret).update(request.profileId).digest(),
    ) ||
    !["open", "layout", "turn", "discover"].includes(request.mode) ||
    typeof request.site !== "string" ||
    !/^[a-z][a-z0-9-]{0,40}$/u.test(request.site) ||
    [request.input, request.model, request.reasoning, request.conversationUrl].some(
      (value) => value !== undefined && typeof value !== "string",
    )
  )
    throw Error("Invalid Web AI request.");
  if (
    request.attachments !== undefined &&
    (!Array.isArray(request.attachments) ||
      request.attachments.length > 32 ||
      !request.attachments.every((file) => {
        if (typeof file !== "string" || !NodePath.isAbsolute(file)) return false;
        const folder = NodePath.dirname(file);
        return (
          /^qagents-web-attachments-[a-zA-Z0-9]{6}$/u.test(NodePath.basename(folder)) &&
          NodePath.dirname(folder) === NodePath.resolve(NodeOS.tmpdir()) &&
          NodeFS.lstatSync(folder).isDirectory() &&
          NodeFS.lstatSync(file).isFile()
        );
      }))
  )
    throw Error("Invalid Web AI attachment.");
  return request;
}

/** One bounded request per local connection. No listening TCP port, tokens or endpoints on disk. */
export function startWebChatHost() {
  const secret = NodeCrypto.randomBytes(32).toString("hex");
  let directory: string | undefined;
  try {
    // POSIX sockets need a private directory. Windows uses a named pipe.
    if (NodePath.sep === "/")
      directory = NodeFS.mkdtempSync(
        NodePath.join(
          Buffer.byteLength(NodeOS.tmpdir()) < 75 ? NodeOS.tmpdir() : "/tmp",
          "qa-web-",
        ),
      );
  } catch {
    return;
  }
  const pipe = directory
    ? NodePath.join(directory, "ipc")
    : "\\\\.\\pipe\\qa-web-" + NodeCrypto.randomUUID();
  const sockets = new Set<NodeNet.Socket>();
  const server = NodeNet.createServer((socket) => {
    if (sockets.size >= 24) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    const controller = new AbortController();
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      sockets.delete(socket);
      controller.abort();
    });
    socket.setTimeout(8000, () => socket.destroy());
    let json = "";
    socket.setEncoding("utf8");
    socket.on("data", function receive(chunk) {
      json += chunk;
      if (json.length > 196608) {
        socket.destroy();
        return;
      }
      if (!json.includes("\n")) return;
      socket.removeListener("data", receive);
      socket.setTimeout(0);
      void (async () => {
        const { profileId, mode, site, input, model, reasoning, conversationUrl, attachments } =
          decode(json, secret);
        json = "";
        const dir = webChatDirectory();
        if (!dir) throw Error("Desktop is not ready.");
        const result = await runWebChat(
          dir,
          { profileId, mode, site, input, model, reasoning, conversationUrl, attachments },
          controller.signal,
        );
        if (!socket.destroyed) socket.end(JSON.stringify(result) + "\n");
      })().catch(() => {
        if (!socket.destroyed)
          socket.end(
            JSON.stringify({ error: "Не удалось выполнить запрос Web AI в приложении." }) + "\n",
          );
      });
    });
  });
  const clean = () => {
    registerWebChatEndpoint(undefined);
    for (const peer of sockets) peer.destroy();
    server.close();
    if (directory) {
      try {
        NodeFS.rmdirSync(directory);
      } catch {
        /* Only remove our empty private directory. */
      }
    }
  };
  server.once("error", clean);
  server.listen(pipe).unref();
  registerWebChatEndpoint({ pipe, secret });
  app.once("will-quit", clean);
}
