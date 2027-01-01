import type { NoticeState, NoticeStore } from "./notice-rules";

/** A restart forgets that notices were on, as it forgets the topics. */
export class MemoryNotices implements NoticeStore {
  private state: NoticeState | null = null;
  async readNotices() {
    return structuredClone(this.state);
  }
  async changeNotices(change: (state: NoticeState | null) => NoticeState | null) {
    this.state = structuredClone(change(structuredClone(this.state)));
    return structuredClone(this.state);
  }
}
