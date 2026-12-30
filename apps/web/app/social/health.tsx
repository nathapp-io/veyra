import { useEffect, useState } from "react";
import type { SocialHealth, SocialView, WorkerPulse } from "@veyra/contracts";
import { label, local, request } from "./shared";

const reasons = {
  overdue: "Overdue",
  missed: "Missed time",
  held: "Paused",
  uncertain: "Verify on network",
  stuck: "Delivery stalled",
  disabled: "Live delivery disabled",
};
const time = (value: number) =>
  local(new Date(value).toISOString()).replace("T", " ") + " MYT";
function Pulse({ name, pulse }: { name: string; pulse: WorkerPulse }) {
  return (
    <p>
      <b>
        {name} · {pulse.state}
      </b>
      {pulse.lastSuccess !== undefined &&
        " · Last check " + time(pulse.lastSuccess)}
      {pulse.failures > 0 && " · " + pulse.failures + " consecutive failures"}
    </p>
  );
}
export function Health({
  board,
  secret,
}: {
  board: SocialView;
  secret: string;
}) {
  const [status, set] = useState<SocialHealth>(),
    [failed, fail] = useState(false);
  useEffect(() => {
    if (!board.durable) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const data = await request<SocialHealth>(
          "social/health",
          secret,
          undefined,
          AbortSignal.timeout(15000),
        );
        if (active) {
          set(data);
          fail(false);
        }
      } catch {
        if (active) fail(true);
      } finally {
        if (active) timer = setTimeout(poll, 30000);
      }
    }
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [board, secret]);
  if (!board.durable) return null;
  if (failed)
    return (
      <p className="notice" role="alert">
        Scheduler status unavailable. Check the API before retrying a delivery.
      </p>
    );
  if (!status) return <p>Checking scheduler…</p>;
  const account = (id: string) => {
    const a = board.accounts.find((a) => a.id === id);
    return a ? label(a) : "Refresh to load account";
  };
  const warnings = status.connections.filter((c) =>
    ["expiring", "expired", "unavailable"].includes(c.state),
  );
  const problems =
    status.issues.length +
    warnings.length +
    [status.dispatch, status.refresh].filter((p) =>
      ["failed", "stalled"].includes(p.state),
    ).length;
  return (
    <details className="box">
      <summary>
        Scheduler · {status.dispatch.state} · {problems} to review
      </summary>
      {status.version !== board.version && (
        <p>Planner activity changed. Refresh to see the latest posts.</p>
      )}
      <Pulse name="Publishing" pulse={status.dispatch} />
      <Pulse name="Token renewal" pulse={status.refresh} />
      {status.issues.map((i) => (
        <p key={i.post}>
          {reasons[i.reason]} · {account(i.account)} · {i.title} ·{" "}
          {local(i.at).replace("T", " ")} MYT
        </p>
      ))}
      {status.connections.map((c) => (
        <p key={c.account}>
          {account(c.account)} · {c.state === "missing" ? "Manual" : c.state}
          {c.expiresAt !== undefined && " · " + time(c.expiresAt)}
          {c.renewable && status.renewal
            ? " · Automatic renewal"
            : c.state === "expired" || c.state === "expiring"
              ? " · Reconnect in Accounts"
              : ""}
        </p>
      ))}
    </details>
  );
}
