import type { Topic } from "@veyra/contracts";
import type { StudioResult, StudioRun, StudioStartInput } from "../topics/studio-store";
import { automaticRun, type AutomaticOrigin, type AutomaticRun, type AutomationStore, type Pick, type StandingConsent } from "./standing";

interface Host {
  topic(id: string): { topic: Topic; archived: boolean; saved: boolean } | undefined;
  hasBrand(id: string): boolean;
  runs(): Iterable<StudioRun>;
  start(input: StudioStartInput): Promise<StudioResult>;
}

/** Consents and picks of the memory store. A restart forgets them, so nothing starts by itself. */
export class MemoryAutomation implements AutomationStore {
  private readonly standing = new Map<string, StandingConsent>();
  private readonly picks = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly host: Host) {}

  private locked<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }
  async listStanding() {
    // A deleted brand takes its consent along, as the foreign key does.
    for (const id of this.standing.keys()) if (!this.host.hasBrand(id)) this.standing.delete(id);
    return structuredClone([...this.standing.values()]);
  }
  changeStanding(brandId: string, change: (row: StandingConsent | null) => StandingConsent | null) {
    return this.locked(async () => {
      const id = brandId.toLowerCase();
      if (!this.host.hasBrand(id)) { this.standing.delete(id); return false; }
      const next = change(structuredClone(this.standing.get(id) ?? null));
      if (next) this.standing.set(id, structuredClone({ ...next, brandId: id })); else this.standing.delete(id);
      return true;
    });
  }
  async listPicks(): Promise<Pick[]> {
    return [...this.picks].filter(([topicId, brandId]) => this.host.topic(topicId)?.topic.brandId === brandId)
      .map(([topicId, brandId]) => ({ topicId, brandId }));
  }
  async setPick(topicId: string, brandId: string | null) {
    const id = topicId.toLowerCase();
    const current = this.host.topic(id)?.topic.brandId;
    if (brandId === null) { this.picks.delete(id); return true; }
    if (current !== brandId.toLowerCase()) return false;
    if (this.picks.get(id) !== current) { this.picks.delete(id); this.picks.set(id, current); }
    return true;
  }
  async listAutomaticRuns(since: number): Promise<AutomaticRun[]> {
    return [...this.host.runs()].filter(run => run.auto && (run.auto.startedAt >= since || run.status !== "stopped"))
      .map(run => { const { saved = false, archived = true } = this.host.topic(run.topicId) ?? {}; return automaticRun(run, saved, archived); })
      .sort((a, b) => a.startedAt - b.startedAt);
  }
  startAutomatic(input: StudioStartInput & { topicId: string; auto: AutomaticOrigin }, since: number,
    allowed: (standing: StandingConsent[], runs: AutomaticRun[]) => boolean) {
    return this.locked(async (): Promise<StudioResult> => {
      const picked = (await this.listPicks()).some(pick => pick.topicId === input.topicId && pick.brandId === input.auto.brandId);
      if (!picked || !allowed(await this.listStanding(), await this.listAutomaticRuns(since))) return { conflict: true };
      const run = await this.host.start(input);
      if (run && !("conflict" in run)) this.picks.delete(input.topicId);
      return run;
    });
  }
}
