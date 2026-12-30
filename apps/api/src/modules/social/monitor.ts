import type {
  Account,
  SocialBoard,
  SocialHealth,
  WorkerPulse,
} from "@veyra/contracts";

export const missedWindow = "Time missed or processing limit reached. Review schedule.";

// One instance per API process. A busy cycle never overlaps the next one.
export class WorkerWatch {
  private running = false;
  private started?: number;
  private success?: number;
  private failures = 0;
  constructor(readonly interval: number) {}
  async tick(task: () => Promise<void>) {
    if (this.running) return;
    this.running = true;
    this.started ??= Date.now();
    try {
      await task();
      this.success = Date.now();
      this.failures = 0;
    } catch {
      this.failures++;
    } finally {
      this.running = false;
    }
  }
  snapshot(enabled: boolean, now = Date.now()): WorkerPulse {
    const last = this.success ?? this.started;
    const state = !enabled
      ? "disabled"
      : this.failures
        ? "failed"
        : last !== undefined && now - last > this.interval * 3
          ? "stalled"
          : this.success !== undefined
            ? "healthy"
            : "starting";
    return { state, lastSuccess: this.success, failures: this.failures };
  }
}
type Connection = SocialHealth["connections"][number];
export function inspectQueue(
  board: SocialBoard,
  live: boolean,
  health: (a: Account) => Omit<Connection, "account">,
  now = Date.now(),
) {
  const issues: SocialHealth["issues"] = [];
  for (const p of board.posts) {
    const job = p.dispatch;
    let reason: SocialHealth["issues"][number]["reason"] | undefined;
    if (job?.state === "uncertain") reason = "uncertain";
    else if (job?.state === "sending" && Date.parse(job.next) <= now)
      reason = "stuck";
    else if (job?.state === "queued" && !live) reason = "disabled";
    else if (p.state === "paused")
      reason = p.history.at(-1)?.action === missedWindow ? "missed" : "held";
    else if (p.state === "scheduled" && job?.state !== "sending") {
      const late = now - Date.parse(p.at);
      if (late > 900000) reason = "missed";
      else if (late >= 0 && (!job || Date.parse(job.next) + 30000 <= now))
        reason = "overdue";
    }
    if (reason)
      issues.push({
        post: p.id,
        title: p.title,
        account: p.account,
        at: p.at,
        reason,
      });
  }
  const connections = board.accounts
    .filter((a) => a.network !== "tiktok")
    .map((a) => {
      const { state, expiresAt, renewable } = health(a);
      return { account: a.id, state, expiresAt, renewable };
    });
  return { issues, connections };
}
