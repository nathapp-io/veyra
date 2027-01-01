import type { OutputKind, Topic, TopicProgress } from "@veyra/contracts";

/** What a creator can be asked for, in the order the page shows it. */
export const groups = [
  "Check the example",
  "Recheck evidence",
  "Verify claims",
  "Read a draft",
  "Review a post or script",
  "Review a cut",
  "Make requested changes",
  "Look at a stopped run",
] as const;
export type Group = (typeof groups)[number];

export interface Waiting {
  /** Differs once the thing asked about changes. Ids and versions only. */
  key: string;
  group: Group;
  topic: string;
  title: string;
  text: string;
  /** The link's own words. */
  action: string;
  href: string;
  /** The row is about a run that Veyra started. */
  auto: boolean;
}

type Ask = [group: Group, state: string, text: string, action: string, section: string];
const sections = { Post: "post", Video: "video" } as const;
const names = { Post: "Post", Video: "script" } as const;
const first = (text: string) => text[0]!.toUpperCase() + text.slice(1);

/** The shared read gives hints. The section a row opens checks everything again. */
function asks(topic: Topic, row: TopicProgress): Ask[] {
  const kinds = (["Post", "Video"] as const).filter(
    (kind) => topic.format === "Both" || topic.format === kind,
  );
  const found: Ask[] = [];
  const { run } = row;
  const label = (kind: OutputKind) => names[kind] + " r" + row[kind]!.version;
  const missing = kinds.filter((kind) => !row[kind]);

  if (run?.example)
    found.push(["Check the example", run.mark ?? "", "The draft run asks if its example fits", "Check example", "studio"]);

  const stale = kinds.filter((kind) => row[kind]?.needsReview);
  if (stale.length)
    found.push(["Recheck evidence", stale.map(label).join(), `Evidence behind ${stale.map(label).join(" and ")} changed`, "Recheck evidence", "brief"]);

  if (row.openClaims)
    found.push(["Verify claims", String(row.openClaims), row.openClaims === 1 ? "1 claim to check" : row.openClaims + " claims to check", "Check claims", "research"]);

  // The server has the same rules in notice-rules.ts; one set of rows tests both.
  const has = (kind: OutputKind) => (kind === "Post" ? run?.post : run?.video);
  // Narration and video may wait long for the local worker. The Post needs neither.
  const written = (run?.status === "queued" || run?.status === "running") && !run.example && kinds.every(has);
  const drafted = missing.filter((kind) => has(kind) && (!written || kind === "Post"));
  if (run && (run.status === "review" || written) && drafted.length)
    found.push([
      "Read a draft",
      // The version moves with every scene, which changes nothing about the Post.
      (written ? "written " + (run.mark ?? "").split(".")[0] : run.mark) ?? "",
      first(drafted.map((kind) => "a " + names[kind]).join(" and ")) + (drafted.length > 1 ? " are" : " is") + " drafted, not saved yet",
      "Open draft run",
      "studio",
    ]);

  for (const kind of kinds) {
    const head = row[kind];
    if (!head || head.needsReview) continue;
    const name = label(kind);
    const state = name + head.status;
    if (head.status === "Draft" || head.status === "In review")
      found.push([
        "Review a post or script",
        state,
        first(name) + (head.status === "Draft" ? " is saved, not reviewed yet" : " waits for your decision"),
        "Review " + names[kind],
        sections[kind],
      ]);
    if (head.status === "Changes requested")
      found.push(["Make requested changes", state, "You asked for changes to " + name, "Revise " + names[kind], sections[kind]]);
    // Nobody can decide on a cut before its script is approved.
    if (head.status !== "Approved" || !head.cut) continue;
    if (head.cut.status === null)
      found.push(["Review a cut", head.cut.id, `The cut of ${name} is ready to watch`, "Review cut", "preview"]);
    if (head.cut.status === "Changes requested")
      found.push(["Make requested changes", head.cut.id, `You asked for changes to the cut of ${name}`, "Open preview", "preview"]);
  }

  const stopped = run?.status === "blocked" || run?.status === "failed";
  // Work saved by hand holds a run back, which matters only while it still has something to give.
  if (run && stopped && !run.example && !(run.held && !missing.length))
    found.push(["Look at a stopped run", run.mark ?? run.status, "The draft run stopped and needs you", "Open draft run", "studio"]);
  return found;
}

/** Every decision that waits, by group and then in the order of the topics. */
export function waiting(topics: Topic[], rows: Map<string, TopicProgress>): Waiting[] {
  const all = topics.flatMap((topic) => {
    const row = rows.get(topic.id);
    return (row ? asks(topic, row) : []).map(([group, state, text, action, section]): Waiting => ({
      key: [groups.indexOf(group), section, topic.id, state].join("|"),
      group,
      topic: topic.id,
      title: topic.title,
      text,
      action,
      href: "/?topic=" + encodeURIComponent(topic.id) + "&section=" + section,
      auto: section === "studio" && row?.run?.auto === true,
    }));
  });
  return groups.flatMap((group) => all.filter((item) => item.group === group));
}
