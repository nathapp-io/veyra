import { useCallback, useEffect, useRef, useState } from "react";
import type { Result, TelegramNotices, TelegramTest } from "@veyra/contracts";

export class NoticesError extends Error {
  constructor(readonly status: number) {
    super("Telegram notices request failed");
  }
}
async function send(path: string, method = "GET", body?: unknown): Promise<unknown> {
  const res = await fetch("/api/notices" + path, { method, cache: "no-store",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  if (!res.ok) throw new NoticesError(res.status);
  const answer: Result<unknown> = await res.json();
  if (answer.ret !== 0) throw new NoticesError(0);
  return answer.data;
}
const problems = [null, "refused", "unreachable"];
function notices(value: unknown): TelegramNotices {
  const v = value as TelegramNotices;
  if (!v || !["unset", "off", "on"].includes(v.state) || !problems.includes(v.problem) || typeof v.example !== "string") throw new NoticesError(0);
  return v;
}
export const turnNotices = async (on: boolean) => notices(await send("", "PUT", on ? { on, confirmed: true } : { on }));
export async function testNotices(): Promise<TelegramTest> {
  const v = (await send("/test", "POST")) as TelegramTest;
  if (!v || typeof v.sent !== "boolean" || !problems.includes(v.problem)) throw new NoticesError(0);
  return { ...v, notices: notices(v.notices) };
}

/** Where the Telegram messages stand. Null while it is read. */
export function useNotices() {
  const [state, setState] = useState<TelegramNotices | "failed" | null>(null);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const turn = ++latest.current;
    const next = await send("").then(notices).catch(() => "failed" as const);
    if (turn === latest.current) setState(next);
  }, []);
  /** An answer to a change is newer than any read under way. */
  const apply = useCallback((next: TelegramNotices) => {
    latest.current++;
    setState(next);
  }, []);
  useEffect(() => {
    void reload();
    const again = () => void reload();
    window.addEventListener("focus", again);
    return () => {
      latest.current++;
      window.removeEventListener("focus", again);
    };
  }, [reload]);
  return { notices: state, reload, apply };
}
