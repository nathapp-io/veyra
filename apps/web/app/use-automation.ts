import { useCallback, useEffect, useRef, useState } from "react";
import type { AutomationInput, AutomationTerms, BrandAutomation, Result, StudioOutgoingInput, TopicPick } from "@veyra/contracts";

export class AutomationError extends Error {
  constructor(readonly status: number) {
    super("Automatic work request failed");
  }
}
async function send(path: string, method = "GET", body?: unknown): Promise<unknown> {
  const res = await fetch("/api/" + path, { method, cache: "no-store",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  if (!res.ok) throw new AutomationError(res.status);
  const answer: Result<unknown> = await res.json();
  if (answer.ret !== 0) throw new AutomationError(0);
  return answer.data;
}
const count = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;
const pair = (value: AutomationTerms["provider"]) => !!value && typeof value.provider === "string" && typeof value.modelId === "string";
function rows(value: unknown): BrandAutomation[] {
  if (!Array.isArray(value) || !(value as BrandAutomation[]).every((row) => !!row && typeof row.brandId === "string" && ["on", "paused", "ended"].includes(row.state) &&
      [null, "unanswered", "changed"].includes(row.pause) && /^\d{4}-\d{2}-\d{2}$/.test(row.until) && pair(row.provider) &&
      (row.reminders === undefined || row.reminders === true) && [row.perDay, row.today, row.requestsToday, row.requestsMonth].every(count))) throw new AutomationError(0);
  return value as BrandAutomation[];
}
const brand = (id: string) => "brands/" + encodeURIComponent(id) + "/automation";

export const readAutomation = async () => rows(await send("automation"));
export const stopAll = async () => rows(await send("automation", "DELETE"));
export const turnOff = async (id: string) => rows(await send(brand(id), "DELETE"));
export const resume = async (id: string) => rows(await send(brand(id) + "/continue", "POST"));
export const agree = async (id: string, input: AutomationInput) => rows(await send(brand(id), "PUT", input));
export async function readTerms(): Promise<AutomationTerms> {
  const terms = (await send("automation/terms")) as AutomationTerms;
  if (!terms || (terms.provider !== null && !pair(terms.provider)) || !Array.isArray(terms.inputs) || !terms.inputs.every((input) => typeof input === "string") ||
      !Array.isArray(terms.prompts) || !terms.prompts.every((prompt) => !!prompt && typeof prompt.template === "string") || !count(terms.completions)) throw new AutomationError(0);
  return terms;
}
const waits = [null, "off", "paused", "ended", "source", "limit", "full", "turn"];
function pick(value: unknown): TopicPick {
  const v = value as TopicPick;
  if (!v || typeof v.available !== "boolean" || typeof v.picked !== "boolean" || !waits.includes(v.waits)) throw new AutomationError(0);
  return v;
}
const topic = (id: string) => "topics/" + encodeURIComponent(id) + "/automation";
export const readPick = async (id: string) => pick(await send(topic(id)));
export const savePick = async (id: string, picked: boolean) => pick(await send(topic(id), "PUT", { picked }));

/** What each kind of text is, in the words of the agreement. */
export const inputNames: Partial<Record<StudioOutgoingInput, string>> = {
  topic: "The topic's title, format and style",
  "source-excerpts": "The topic's sources and claims, and matching excerpts from the source catalog",
  preferences: "Voice and speed settings",
  "intermediate-text": "The drafts of the same run",
  "example-wish": "An example you ask for",
  "answer-wish": "Your corrections to the main answer",
  "brand-profile": "The whole brand profile, without hashtags",
};

/** The brands that are not off. Null while they are read. */
export function useAutomation() {
  const [state, setState] = useState<BrandAutomation[] | "failed" | null>(null);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const turn = ++latest.current;
    const next = await readAutomation().catch(() => "failed" as const);
    if (turn === latest.current) setState(next);
  }, []);
  /** An answer to a change is newer than any read under way. */
  const apply = useCallback((next: BrandAutomation[]) => {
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
  return { automation: state, reload, apply };
}
