import type { StudioCandidate, StudioExampleCheck } from "@veyra/contracts";
import { COMMON, stem, terms, UNSPACED } from "./studio-terms";
import type { StudioRun } from "./studio-store";

/** Everyday words that carry no checkable fact, so the hint stays short enough to read. */
const PLAIN = new Set(("imagine picture say said suppose someone somebody anyone everyone people person friend you're want try ask wonder know think see look watch take give go went come put " +
  "keep let like seem become turn change start begin stop end finish happen work help show tell call open close send move add leave stay hold bring follow use " +
  "new old same own other another good bad big small large little long short high low fast slow quick easy hard simple full empty whole real right wrong clear sure able ready " +
  "smaller smallest bigger biggest larger largest longer shorter faster slower better best worse worst easier harder " +
  "barely hardly almost nearly already again once twice soon later early late often always never usually mostly simply quickly easily exactly directly instead together away back down " +
  "example situation case thing kind type part way time moment day today year place lot bit number result question answer reason problem idea point " +
  "now here there after before while because until since during through across around against along behind inside outside near next last").split(" ").map(stem));

/**
 * What the creator reads before anything is made from an example. The word hint
 * compares spelling only: a listed word may still be right, and an unlisted one
 * wrong, so it never decides.
 */
export function studioExampleCheck(brief: Extract<StudioCandidate, { output: "Brief" }>, run: StudioRun): StudioExampleCheck {
  const { example, evidence, comparedOn } = brief.brief;
  const cited = evidence.find(block => block.text === example);
  const ids = new Set(cited?.kind === "factual" ? cited.citations : []);
  const known = new Set([run.topic.title, ...(run.preparation?.excerpts ?? []).flatMap(item => [item.title, item.text])].flatMap(text => terms(text).map(stem)));
  const unfamiliar = new Map<string, string>();
  for (const word of terms(`${example} ${comparedOn ?? ""}`)) {
    const root = stem(word);
    // Scripts without spaces arrive as whole clauses, which this cannot judge.
    if (!COMMON.has(word) && !PLAIN.has(root) && !UNSPACED.test(word) && !known.has(root) && !unfamiliar.has(root)) unfamiliar.set(root, word);
  }
  return { candidateId: brief.id, text: example, comparedOn: comparedOn ?? null,
    sources: brief.citations.filter(item => ids.has(item.id)).map(({ title, citation, quote }) => ({ title, citation, quote })),
    unfamiliar: [...unfamiliar.values()] };
}
