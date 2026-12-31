/** Turn a model's answer into the next caption, or null when it adds nothing. */
export type Merge = (caption: string, answer: string) => string | null;

export const adapted: Merge = (_caption, answer) => answer.trim() || null;

// A tag needs a letter, so an issue number or a Markdown heading is not one.
const tag = /#(?=[\p{N}_]*\p{L})[\p{L}\p{M}\p{N}_]+/gu;

/** Add only the hashtags the caption does not have yet, whatever their case. */
export const withHashtags: Merge = (caption, answer) => {
  const seen = new Set((caption.match(tag) ?? []).map((t) => t.toLowerCase()));
  const fresh = (answer.match(tag) ?? []).filter((t) => {
    const key = t.toLowerCase();
    return !seen.has(key) && !!seen.add(key);
  });
  if (!fresh.length) return null;
  const text = caption.trimEnd();
  return (text ? text + "\n\n" : "") + fresh.join(" ");
};
