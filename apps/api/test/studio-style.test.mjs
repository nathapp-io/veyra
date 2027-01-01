// How a finished draft reads beside its sources. Synthetic text, modelled on real slips.
import test from "node:test";
import assert from "node:assert/strict";
import { copiedFromSources, longSentences, sentenceLimit, sentences, widerThanSources } from "../dist/modules/topics/studio-style.js";
import { studioWordCheck } from "../dist/modules/topics/studio-example.js";

const wide = (text, quotes = ["Storage is slower than memory."], ...settled) => widerThanSources([{ text, quotes }], settled);
test("a sentence that says more than its quotes is named", () => {
  for (const text of ["When it fills up, nothing breaks.", "This never fails.", "Often it is out of room.", "Most computers do this.", "Everyone has this.", "That guarantees a faster start.", "All files get smaller.", "All your files are safe.", "No file is lost.", "It fails every single time.", "Nothing new breaks."]) assert.deepEqual(wide(text), [text]);
  assert.deepEqual(wide("It slows down. Nothing breaks. Close it."), ["Nothing breaks."], "only the sentence itself");
});
test("narrow, supported, asked and approved sentences are not", () => {
  for (const text of ["It is not always broken.", "It isn't usually the disk.", "That fix costs nothing.", "Is it always slow?", "Almost there.", "Put most of it away.", "Close any program.", "The nevertheless case.", "It is slower.", "This is not guaranteed.", "It won't ever be perfect.", "Not all files shrink.", "The button says “Always allow”.", "Is it always slow?”", "There is no file manager here."]) assert.deepEqual(wide(text), [], text);
  assert.deepEqual(wide("It usually helps.", ["Typically this helps."]), [], "a source with the same kind of word"); assert.deepEqual(wide("It never helps.", ["Typically this helps."]), ["It never helps."]);
  assert.deepEqual(wide("Nothing is lost.", [], "Nothing is lost."), []); assert.deepEqual(wide("You never lose a file.", [], "Files never go missing."), [], "the approved answer is as strong");
  assert.deepEqual(wide("Your battery never dies.", [], "Zipping never changes a file."), ["Your battery never dies."], "but only about the same thing"); assert.deepEqual(wide("It always works.", ["It does not always work."]), ["It always works."]);
});
test("sentence length follows the brand's own examples", () => {
  assert.equal(sentenceLimit(undefined), 25); assert.equal(sentenceLimit([]), 25); assert.equal(sentenceLimit(["Close some.", "Go home early."]), 12); assert.equal(sentenceLimit(["one two three four five six seven eight nine ten eleven twelve."]), 16); assert.equal(sentenceLimit(["w ".repeat(60)]), 25);
  assert.deepEqual(longSentences(["One two three. One two three four five."], 4), ["One two three four five."]); assert.deepEqual(sentences("It has 3.5 GB. It works.\nNew line"), ["It has 3.5 GB.", "It works.", "New line"]); assert.deepEqual(sentences("Ask Dr. Lim, e.g. Monday. Then go."), ["Ask Dr. Lim, e.g. Monday.", "Then go."]);
});
test("eight words in a row from a source are named, seven are not", () => {
  const quote = "The more memory you have, the more applications it can open";
  assert.deepEqual(copiedFromSources([{ text: "So the more memory you have, the more applications run.", quotes: [quote] }]), ["the more memory you have, the more applications"]);
  assert.deepEqual(copiedFromSources([{ text: "So the more memory you have, the more programs run.", quotes: [quote] }]), []);
});
test("the draft check adds these hints only when there is something to say", () => {
  const citations = [{ id: "c1", excerptId: "s", claimId: null, title: "T", citation: "C", quote: "Storage is slower than memory." }], fact = (text, ids = ["c1"]) => ({ kind: "factual", text, citations: ids });
  const post = (...texts) => ({ output: "Post", shape: 2, blocks: texts.map((t) => fact(t)), short: "", shortBlocks: [], citations }), run = { topic: { title: "Memory" }, candidates: [], steps: [], preparation: { excerpts: [{ title: "T", text: citations[0].quote }], brand: { examples: ["Close some. Go home early."], avoidWords: [] } } };
  const video = { output: "Video", shape: 2, citations, sceneCitations: [["c1"]], storyboard: { scenes: [{ line: "Nothing breaks.", caption: "Slow" }] }, sceneGraphics: [] };
  const clean = studioWordCheck(post("Storage is slower."), null, run); for (const key of ["wider", "copied", "long"]) assert.equal(key in clean, false);
  const long = "This sentence keeps going on and on until it has clearly more than twelve words.";
  const found = studioWordCheck(post("Nothing breaks.", long, long + " Short."), video, run); assert.deepEqual(found.wider, ["Nothing breaks."]); assert.deepEqual(found.long, { count: 2, of: 4, limit: 12 });
  const corrected = { ...run, corrections: ["Nothing breaks when storage helps out."] }; assert.equal("wider" in studioWordCheck(post("Nothing breaks when storage helps."), null, corrected), false, "the creator's own correction counts");
  const short = { ...post("Storage is slower."), shortBlocks: [fact("It never fails.")] }; assert.deepEqual(studioWordCheck(short, null, run).wider, ["It never fails."]);
});
