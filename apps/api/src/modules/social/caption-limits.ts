import type { Network } from "@veyra/contracts";
import { LINK } from "./versions";

// The composer counts while the creator types, in web/app/social/caption-length.ts.
// One set of captions tests both.
const TAG = /#(?=[\p{N}_]*\p{L})[\p{L}\p{M}\p{N}_]+/gu;
const MENTION = /(?<![\p{L}\p{N}._@/])@[A-Za-z0-9_](?:[A-Za-z0-9._]*[A-Za-z0-9_])?/gu;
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
        const single = code <= 4351 || (code >= 8192 && code <= 8205) || (code >= 8208 && code <= 8223) || (code >= 8242 && code <= 8247);
        length += single ? 1 : 2;
      }
  }
  return length;
}
const points = (text: string) => [...text].length;

export const NETWORKS: Record<Network, { name: string; max: number | null; size: (text: string) => number }> = {
  x: { name: "X", max: 280, size: xLength },
  instagram: { name: "Instagram", max: 2200, size: points },
  tiktok: { name: "TikTok", max: 2200, size: (text) => text.length },
  facebook: { name: "Facebook", max: null, size: points },
};
export const hashtags = (text: string) => (text.match(TAG) ?? []).length;
export const mentions = (text: string) => (text.match(MENTION) ?? []).length;
