import type { Source } from "@veyra/contracts";
import type { TopicStore } from "../topics/topic-store";
import { approved } from "./video";

/** Whether exactly this revision is still the approved one, with current evidence. */
export async function isCurrent(
  topics: TopicStore,
  s: Source,
  job?: string,
  active?: ReadonlySet<string>,
): Promise<boolean> {
  if (
    s.captionRevision &&
    !(await isCurrent(topics, {
      topic: s.topic,
      kind: "Post",
      revision: s.captionRevision,
    }))
  )
    return false;
  if (job) {
    const cut = await approved(topics, s.topic, active);
    return cut?.job === job && cut.revision === s.revision;
  }
  const view = await topics.readRevisions(s.topic, s.kind);
  const head = view && "history" in view ? view.history[0] : undefined;
  return (
    !!head &&
    head.revision.id === s.revision &&
    head.editorial?.status === "Approved" &&
    !head.needsReview
  );
}
