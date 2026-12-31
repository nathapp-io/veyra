import type { FormEvent } from "react";
import type { Merge } from "./suggestion";
import type { Account, SocialChange, Result } from "@veyra/contracts";
export const networks = {
  instagram: "Instagram",
  facebook: "Facebook",
  tiktok: "TikTok",
  x: "X",
};
export const local = (iso: string) =>
  new Date(Date.parse(iso) + 28800000).toISOString().slice(0, 16);
export const iso = (s: string) => new Date(s + "+08:00").toISOString();
export const label = (a: Account) =>
  networks[a.network] + " · " + a.name + " · " + a.language;
export const value = (f: FormData, name: string) => String(f.get(name) ?? "");
export function form(fn: (data: FormData) => void) {
  return (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    fn(new FormData(e.currentTarget));
  };
}
export async function request<T>(
  url: string,
  key: string,
  body?: unknown,
  signal?: AbortSignal,
) {
  const r = await fetch("/api/" + url, {
    cache: "no-store",
    signal,
    headers: {
      ...(key ? { Authorization: "Bearer " + key } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
  if (r.status === 401) throw Error("Enter the social owner key.");
  if (r.status === 409)
    throw Error(
      "Another tab updated the planner. Refresh and review your changes.",
    );
  if (!r.ok)
    throw Error("Request failed. Check the service and configuration.");
  const result: Result<T> & { message?: string } = await r.json();
  if (result.ret !== 0) throw Error(result.message || "Check your input.");
  return result.data;
}
export type Save = (change: SocialChange, after?: () => void) => void;
/** How the review may turn an answer into the caption it was asked for. */
export type Use = {
  caption: string;
  merge: Merge;
  apply: (caption: string) => void;
};
export type Ask = (prompt: string, use?: Use) => void;
export function Destinations({ accounts }: { accounts: Account[] }) {
  return (
    <select required aria-label="Account" name="account">
      {accounts.map((a) => (
        <option value={a.id} key={a.id}>
          {label(a)}
        </option>
      ))}
    </select>
  );
}

export type Sync = (account: Account, id?: string, reply?: string) => void;
