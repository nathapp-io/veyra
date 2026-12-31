import type { Network } from "@veyra/contracts";

// The API checks links with the same pattern in social/versions.ts.
const LINK =
  /https?:\/\/[!-~]+(?:(?<=[/=_-])[^\s\p{P}!-~]+[!-~]*)*|(?<![\w@.-])(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|app|ai|co|my|sg|cn|id|asia|shop|store|online|site|xyz|biz|edu|gov|info|me|tv|uk)(?![\w-])(?:\/[!-~]*)?/giu;
const TAG = /#(?=[\p{N}_]*\p{L})[\p{L}\p{M}\p{N}_]+/gu;
const EMOJI = /\p{Emoji_Presentation}|\p{Regional_Indicator}|[\uFE0F\u20E3]/u;
const parts = new Intl.Segmenter("en", { granularity: "grapheme" });

/** https://docs.x.com/fundamentals/counting-characters */
function xLength(text: string): number {
  let length = 0;
  const rest = text.normalize("NFC").replace(LINK, (link) => {
    length += 23;
    // Punctuation after a link is not part of it.
    let end = link.length;
    while (end > 0 && ".,;:!?'\")]}".includes(link[end - 1]!)) end--;
    return link.slice(end);
  });
  for (const { segment } of parts.segment(rest)) {
    if (EMOJI.test(segment)) length += 2;
    else
      for (const char of segment) {
        const code = char.codePointAt(0)!;
        const single =
          code <= 4351 ||
          (code >= 8192 && code <= 8205) ||
          (code >= 8208 && code <= 8223) ||
          (code >= 8242 && code <= 8247);
        length += single ? 1 : 2;
      }
  }
  return length;
}

const limits = {
  x: { name: "X", max: 280, size: xLength },
  instagram: { name: "Instagram", max: 2200, size: (t: string) => [...t].length },
  tiktok: { name: "TikTok", max: 2200, size: (t: string) => t.length },
};

/** How long a caption is for its network. A warning never blocks saving. */
export function captionNote(
  network: Network,
  text: string,
): { note: string; warn: boolean } {
  if (network === "facebook")
    return { note: [...text].length + " characters", warn: false };
  const { name, max, size } = limits[network];
  const used = size(text);
  const notes = [used + " of " + max + " characters"];
  if (used > max) notes.push("Too long for " + name);
  if (network === "instagram" && (text.match(TAG) ?? []).length > 5)
    notes.push("Instagram may allow only 5 hashtags");
  return notes.length === 1
    ? { note: notes[0]!, warn: false }
    : { note: notes.join(". ") + ".", warn: true };
}
