import {
  type ChatTranslator,
  LOCAL_CHAT_HISTORY_LIMIT_MAX,
  LOCAL_CHAT_HISTORY_LIMIT_MIN,
  LOCAL_CHAT_MAX_TOKENS_MAX,
  LOCAL_CHAT_MAX_TOKENS_MIN,
} from "./local-chat-model";

/** Keep server diagnostics as data, outside the message template. */
export function localChatNotice(gt: ChatTranslator, message: string): string {
  if (message.startsWith("Endpoint error")) {
    return gt("Endpoint error: {error}", { error: message.replace(/^Endpoint error:?[ ]*/u, "") });
  }
  if (message.startsWith("Max tokens must be between ")) {
    return gt("Max tokens must be between {min} and {max}.", {
      min: LOCAL_CHAT_MAX_TOKENS_MIN,
      max: LOCAL_CHAT_MAX_TOKENS_MAX,
    });
  }
  if (message.startsWith("History length must be ")) {
    const range = { min: LOCAL_CHAT_HISTORY_LIMIT_MIN, max: LOCAL_CHAT_HISTORY_LIMIT_MAX };
    return message.includes("whole number")
      ? gt("History length must be a whole number between {min} and {max}.", range)
      : gt("History length must be between {min} and {max}.", range);
  }
  // A diagnostic from a runtime may contain raw JSON or ICU-like placeholders.
  return /[{}]/u.test(message) ? message : gt(message);
}
