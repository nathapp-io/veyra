import type { Sent } from "./notice-rules";

const TOKEN = /^\d{5,20}:[\w-]{30,100}$/;
/** A private chat has a positive number. Groups and channels do not. */
const CHAT = /^[1-9]\d{0,19}$/;
const DAY_SECONDS = 86_400;

export interface TelegramClient {
  send(text: string): Promise<Sent>;
}
/** Names of the settings that are present but unusable. Values are never repeated. */
export function malformed(env: NodeJS.ProcessEnv): string[] {
  return ([["VEYRA_TELEGRAM_BOT_TOKEN", TOKEN], ["VEYRA_TELEGRAM_CHAT_ID", CHAT]] as const)
    .filter(([name, form]) => env[name] && !form.test(env[name])).map(([name]) => name);
}
/**
 * The only code that knows the token. It is part of the request address, so no
 * error from here carries one: a failure is an answer, never an exception.
 */
export function telegramClient(env: NodeJS.ProcessEnv, request: typeof fetch = (...args) => fetch(...args), limitMs = 10_000): TelegramClient | null {
  const token = env.VEYRA_TELEGRAM_BOT_TOKEN ?? "", chat = env.VEYRA_TELEGRAM_CHAT_ID ?? "";
  if (!TOKEN.test(token) || !CHAT.test(chat)) return null;
  return {
    async send(text) {
      try {
        const answer = await request(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(limitMs),
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: chat, text }),
        });
        const body = await answer.json().catch(() => null) as { ok?: unknown; parameters?: { retry_after?: unknown } } | null;
        if (answer.ok && body?.ok === true) return { ok: true };
        if (answer.status === 429) {
          const after = Number(body?.parameters?.retry_after);
          return { ok: false, problem: "unreachable", ...(after > 0 ? { after: Math.min(after, DAY_SECONDS) * 1000 } : {}) };
        }
        return { ok: false, problem: [400, 401, 403, 404].includes(answer.status) ? "refused" : "unreachable" };
      } catch {
        return { ok: false, problem: "unreachable" };
      }
    },
  };
}
