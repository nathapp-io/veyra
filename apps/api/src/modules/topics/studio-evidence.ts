import type { Claim, Research, StudioCitation, StudioOutput, StudioQuote } from "@veyra/contracts";
import { studioLatestCandidate, type StudioRun } from "./studio-store";

const MAX_CLAIM = 1000;
const MAX_SOURCE = 2048;
const OUTPUTS: StudioOutput[] = ["Brief", "Post", "Video"];
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const size = (text: string) => [...text].length;

/**
 * The claim that decides about one cited quote. A quote bound to a claim is
 * never covered by another. Otherwise a verified claim of the same source that
 * contains the quote settles it, then a dispute, then a claim still open.
 */
function covering(cited: StudioCitation, quote: string, { sources, claims }: Research): Claim | undefined {
  if (cited.claimId !== null) return claims.find(({ id }) => same(id, cited.claimId!));
  const from = new Set(sources.filter(({ value }) => value === cited.citation).map(({ id }) => id));
  const holding = claims.filter(claim => from.has(claim.sourceId) && claim.text.includes(quote));
  return (["verified", "disputed", "open"] as const).map(status => holding.find(claim => claim.status === status)).find(Boolean);
}

/** Everything the current drafts cite, once each, in the order the drafts cite it. */
export function citedQuotes(run: Pick<StudioRun, "candidates" | "steps">, research: Research): StudioQuote[] {
  const found = new Map<string, StudioQuote>();
  for (const output of OUTPUTS) {
    for (const cited of studioLatestCandidate(run as StudioRun, output)?.citations ?? []) {
      const quote = cited.quote.trim();
      const claim = covering(cited, quote, research);
      const text = claim?.text ?? quote;
      const key = claim ? "claim " + claim.id.toLowerCase() : JSON.stringify([cited.citation, quote]);
      const seen = found.get(key);
      if (seen) {
        if (!seen.usedBy.includes(output)) seen.usedBy.push(output);
        continue;
      }
      found.set(key, {
        claimId: claim?.id ?? null, citation: cited.citation, title: cited.title, quote: text, usedBy: [output],
        state: claim?.status ?? (size(text) > MAX_CLAIM || size(cited.citation) > MAX_SOURCE ? "long" : "new"),
        newSource: !claim && !research.sources.some(({ value }) => value === cited.citation),
      });
    }
  }
  const all = [...found.values()];
  // A new quote inside a longer new one of the same source is proven by it.
  const cover = (item: StudioQuote) => item.state !== "new" ? undefined : all
    .filter(other => other !== item && other.state === "new" && other.citation === item.citation && other.quote.includes(item.quote))
    .sort((a, b) => b.quote.length - a.quote.length)[0];
  const covers = new Map(all.map(item => [item, cover(item)]));
  for (const [item, by] of covers) if (by) by.usedBy = OUTPUTS.filter(output => by.usedBy.includes(output) || item.usedBy.includes(output));
  return all.filter(item => !covers.get(item));
}
