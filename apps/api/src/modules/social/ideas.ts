import { randomUUID } from "node:crypto";
import type {
  IdeaProposal,
  SocialBoard,
  SocialChange,
  IdeaMatch,
  Topic,
} from "@veyra/contracts";

export class InvalidPlan extends Error {}
function requireIdea(
  valid: unknown,
  message = "Check the idea details.",
): asserts valid {
  if (!valid) throw new InvalidPlan(message);
}
function line(value: string, max: number) {
  requireIdea(
    typeof value === "string" &&
      value.trim() &&
      value.length <= max &&
      value.isWellFormed() &&
      !/[\r\n\0]/.test(value),
  );
  return value.trim();
}
export function titleKey(title: string) {
  return title
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
}
export function validateProposal(p: IdeaProposal): IdeaProposal {
  requireIdea(
    p &&
      typeof p === "object" &&
      Object.keys(p).every((k) =>
        [
          "title",
          "rationale",
          "audience",
          "sources",
          "format",
          "minutes",
        ].includes(k),
      ),
  );
  requireIdea(
    ["Post", "Video"].includes(p.format) &&
      Number.isSafeInteger(p.minutes) &&
      p.minutes >= 1 &&
      p.minutes <= 10080,
  );
  requireIdea(
    Array.isArray(p.sources) && p.sources.length >= 1 && p.sources.length <= 4,
  );
  const title = line(p.title, 160);
  requireIdea(titleKey(title));
  const sources = p.sources.map((s) => line(s, 240));
  requireIdea(new Set(sources).size === sources.length);
  return {
    title,
    rationale: line(p.rationale, 420),
    audience: line(p.audience, 160),
    sources,
    minutes: p.minutes,
    format: p.format,
  };
}

function localAngles(seed: string, audience: string): IdeaProposal[] {
  const guide = "Find the current primary guide for " + seed;
  return [
    {
      title: "Getting started with " + seed,
      audience,
      format: "Post",
      minutes: 45,
      rationale:
        "Give newcomers a first step they can check before committing time or money.",
      sources: [guide, "Test the first step and record what happened"],
    },
    {
      title: "What does " + seed + " really cost?",
      audience,
      format: "Post",
      minutes: 75,
      rationale:
        "Help readers budget by separating upfront and recurring costs.",
      sources: [
        "Check published pricing and exclusions for " + seed,
        "Collect a dated example with currency and assumptions",
      ],
    },
    {
      title: "One common mistake to test in " + seed,
      audience,
      format: "Video",
      minutes: 120,
      rationale:
        "Show a failure and a correction side by side. Verify that the mistake is common before calling it one.",
      sources: [
        "Find documented issues or support records for " + seed,
        "Reproduce both outcomes with a controlled example",
      ],
    },
    {
      title: "Two approaches to " + seed + " compared",
      audience,
      format: "Video",
      minutes: 180,
      rationale:
        "Help viewers choose by testing two approaches under the same conditions.",
      sources: [
        "Locate original specifications for both approaches",
        "Run the same task twice and keep the results",
      ],
    },
    {
      title: "When is " + seed + " the wrong choice?",
      audience,
      format: "Post",
      minutes: 90,
      rationale:
        "Explore a limit or counterexample so readers can decide when to use an alternative.",
      sources: [
        guide,
        "Find an independent case study that documents limitations",
      ],
    },
  ];
}
function parseBatch(response: string) {
  try {
    requireIdea(typeof response === "string" && response.length <= 8000);
    const rows = JSON.parse(response);
    requireIdea(Array.isArray(rows) && rows.length === 5);
    const proposals = rows.map(validateProposal);
    requireIdea(new Set(proposals.map((p) => titleKey(p.title))).size === 5);
    return proposals;
  } catch {
    throw new InvalidPlan(
      "Expected five distinct ideas in the requested JSON format. Check the response before retrying.",
    );
  }
}

type IdeaChange = Extract<
  SocialChange,
  { op: "propose" | "editIdea" | "acceptIdea" | "rejectIdea" }
>;
export function updateIdeas(b: SocialBoard, c: IdeaChange, now: string) {
  if (c.op === "propose") {
    requireIdea(
      b.accounts.some((a) => a.id === c.account),
      "Choose an account.",
    );
    const seed = line(c.seed, 100),
      audience = line(c.audience, 160),
      batch = randomUUID();
    const proposals =
      c.response === undefined
        ? localAngles(seed, audience).map(validateProposal)
        : parseBatch(c.response);
    (b.ideas ??= []).unshift(
      ...proposals.map((proposal) => ({
        id: randomUUID(),
        batch,
        account: c.account,
        createdAt: now,
        status: "pending" as const,
        origin:
          c.response === undefined ? ("local" as const) : ("model" as const),
        original: structuredClone(proposal),
        proposal,
      })),
    );
    return;
  }
  const idea = b.ideas?.find((i) => i.id === c.id);
  requireIdea(
    idea && idea.status === "pending",
    "Only pending ideas can be changed.",
  );
  if (c.op === "editIdea") {
    idea.proposal = validateProposal(c.proposal);
    idea.editedAt = now;
    return;
  }
  idea.decidedAt = now;
  if (c.op === "rejectIdea") {
    idea.status = "rejected";
    return;
  }
  if (idea.proposal.format === "Video") {
    requireIdea(
      c.style && ["Simple", "Color", "Documentary"].includes(c.style),
      "Choose a video style.",
    );
    idea.style = c.style;
  }
  idea.status = "accepted";
  idea.topic = randomUUID();
}

export function findMatches(
  board: SocialBoard,
  active: Topic[],
  archived: Topic[],
): IdeaMatch[] {
  const library = [
    ...active.map((t) => ({ ...t, archived: false })),
    ...archived.map((t) => ({ ...t, archived: true })),
  ].map((t) => ({ ...t, key: titleKey(t.title) }));
  const exact = new Map(library.map((t) => [t.key, t]));
  const matches: IdeaMatch[] = [];
  for (const idea of board.ideas ?? []) {
    if (idea.status !== "pending") continue;
    const key = titleKey(idea.proposal.title);
    const words = new Set(key.split(" "));
    const match =
      exact.get(key) ??
      library.find((t) => {
        const other = new Set(t.key.split(" "));
        if (Math.min(words.size, other.size) < 3) return false;
        let common = 0;
        for (const word of other) if (words.has(word)) common++;
        return common / Math.max(words.size, other.size) >= 0.8;
      });
    if (match)
      matches.push({
        idea: idea.id,
        topic: match.id,
        title: match.title,
        archived: match.archived,
        exact: key === match.key,
      });
  }
  return matches;
}
export function draftFor(board: SocialBoard, id: string): Topic {
  const idea = board.ideas?.find((i) => i.id === id);
  requireIdea(idea?.topic && idea.status === "accepted");
  return {
    id: idea.topic,
    title: idea.proposal.title,
    format: idea.proposal.format,
    ...(idea.style ? { style: idea.style } : {}),
  };
}
