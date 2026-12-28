import type { StudioDrawingWords, StudioSceneGraphic, StudioSceneLayout } from "@veyra/contracts";

/** Smallest and largest number of items each layout can show; the worker enforces the same bounds. */
type WrittenLayout = Exclude<StudioSceneLayout, "versus">;
const LAYOUTS: Record<WrittenLayout, readonly [number, number]> = {
  card: [0, 0], grid: [2, 4], steps: [2, 4], inside: [2, 4], ask: [3, 3], "ask-photo": [3, 3],
};
const LIMITS = { title: 40, subtitle: 60, name: 30, text: 60 } as const;

/** Included in the numbered storyboard template the creator consents to. */
export const STUDIO_GRAPHICS_SHAPE = '"sceneGraphics":[{"layout":"grid","title":"...","subtitle":"...","items":[{"name":"...","text":"..."}],"highlight":null}]';
/** Shorter than LIMITS so words stay large on a phone; a slightly longer answer is still drawn. */
const ASKED = { title: 24, subtitle: 36, name: 18, text: 32 } as const;
export const STUDIO_GRAPHICS_GUIDE = ` Return sceneGraphics as exactly five drawings, one per scene in order, that show what that scene says. Each has layout, title (at most ${ASKED.title} characters), subtitle (at most ${ASKED.subtitle}, may be ""), items and highlight. Each item has name (at most ${ASKED.name} characters) and text (at most ${ASKED.text} characters, about five words). These words are read on a phone, so shorter is better. Choose each layout by what its scene does, checking in this order. If the scene puts a question or request to something and gives the reply, use "ask-photo" when the input is a picture, described in the first item's text, or "ask" when it is text: exactly 3 items for the input, the question and the answer, whose names are short labels such as "You ask". If it tells 2 to 4 events that happen one after another, use "steps", which joins them with arrows; never use it for a comparison, a list, kinds of one thing, tips, warnings or conditions. If it says what something is made of, or names kinds of one thing, use "inside", with the whole or the group as the first item and its 1 to 3 real parts or kinds after it: only when the scene says the parts belong to that whole, and never for a different thing with a similar name. If it makes one point, such as an opening question or a closing takeaway, use "card", which shows only a title and subtitle with "items":[]. Only if it contrasts 2 to 4 different things, use "grid", which shows them side by side. Each item name appears once in a drawing, and every item must belong under its title: never put a danger under a heading about what is good. A wrong relationship is worse than a repeated layout. highlight is the number of the one item to emphasize, counted from 1, or null. Say only what the scene or its sources say, use only numbers that appear there, do not number the items, and do not copy the caption.`;

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const keyed = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
/** Short single-line text the worker can draw: no control, format or separator characters, except the joiners some scripts need. */
function words(value: unknown, limit: number, empty = false): value is string {
  return typeof value === "string" && value.isWellFormed() && Array.from(value).length <= limit &&
    (empty || value.trim().length > 0) && !/(?![\u200c\u200d])\p{C}|[\p{Zl}\p{Zp}]|(?! )\p{Zs}/u.test(value);
}
/** Words of any drawing, as a creator may type them: complete, trimmed and short enough to draw. */
export function drawingWords(value: unknown): value is StudioDrawingWords {
  const typed = (text: unknown, limit: number, empty = true) => words(text, limit, empty) && text.trim() === text;
  return keyed(value, ["title", "subtitle", "items"]) && typed(value.title, LIMITS.title, false) && typed(value.subtitle, LIMITS.subtitle) &&
    Array.isArray(value.items) && value.items.length <= 4 &&
    value.items.every(item => keyed(item, ["name", "text"]) && typed(item.name, LIMITS.name, false) && typed(item.text, LIMITS.text));
}
/** The same drawing with other words, or null when its layout cannot show them. */
export function reworded(drawing: StudioSceneGraphic, { title, subtitle, items }: StudioDrawingWords): StudioSceneGraphic | null {
  if (!drawingWords({ title, subtitle, items }) || items.length !== drawing.items.length || (drawing.layout.startsWith("ask") && items.some(item => !item.text.trim()))) return null;
  return { layout: drawing.layout, title, subtitle, items: items.map(({ name, text }) => ({ name, text })), highlight: drawing.highlight };
}
const SCALES: Record<string, string> = { percent: "%", thousand: "k", million: "m", billion: "b", trillion: "t" };
/** Every number with its percent sign or scale, so "10" never supports "10%" or "10M". Spelled-out numbers are not seen. */
const numbers = (value: string): string[] => [...value.normalize("NFKC").toLowerCase().replace(/(?<=\d),(?=\d{3})/g, "")
  .matchAll(/(\d*\.?\d+)(?:\s*(%|(?:percent|thousand|million|billion|trillion|[kmbt])(?![\p{L}\p{N}])))?|[^\P{N}\d]/gu)]
  // A digit from another script stays as written: it only matches itself.
  .map(([raw, digits, scale = ""]) => digits === undefined ? raw : Number(digits) + (SCALES[scale] ?? scale));

/**
 * One drawing, or null when it cannot be drawn or shows a number its scene and
 * sources never state. A null scene gets a plain title card: decoration never
 * blocks a run or costs another request.
 */
function graphic(value: unknown, known: ReadonlySet<string>): StudioSceneGraphic | null {
  if (!keyed(value, ["layout", "title", "subtitle", "items", "highlight"])) return null;
  const { layout, title, subtitle, items, highlight } = value;
  if (typeof layout !== "string" || !Object.hasOwn(LAYOUTS, layout) || !Array.isArray(items)) return null;
  const [low, high] = LAYOUTS[layout as WrittenLayout];
  if (items.length < low || items.length > high || !words(title, LIMITS.title) || !words(subtitle, LIMITS.subtitle, true)) return null;
  const drawn: { name: string; text: string }[] = [];
  for (const item of items) {
    if (!keyed(item, ["name", "text"]) || !words(item.name, LIMITS.name) || !words(item.text, LIMITS.text, !layout.startsWith("ask"))) return null;
    drawn.push({ name: item.name, text: item.text });
  }
  if ([title, subtitle, ...drawn.flatMap(item => [item.name, item.text])].flatMap(numbers).some(number => !known.has(number))) return null;
  // A wrong highlight only loses its emphasis.
  const marked = Number.isInteger(highlight) && (highlight as number) >= 1 && (highlight as number) <= drawn.length ? highlight as number : null;
  return { layout: layout as WrittenLayout, title, subtitle, items: drawn, highlight: marked };
}

/** Words that put events in order. "After" and "when" often set a condition instead, so they do not count. */
const IN_ORDER = /\b(?:first(?!\s+(?:line|choice|place|class|hand)\b)|then|next(?!\s+(?:to|door)\b)|once|afterwards?|after that|secondly|finally|lastly|followed by|step by step|in turn|start(?:s|ed)? (?:with|by))\b|首先|然后|接着|随后|最后|先[^。！？]*再|第[一二三四]步/iu;
/** Arrows claim an order. When the spoken line gives none, the same items stand side by side. */
const ordered = (drawing: StudioSceneGraphic | null, line: string): StudioSceneGraphic | null =>
  drawing?.layout === "steps" && !IN_ORDER.test(line) ? { ...drawing, layout: "grid" } : drawing;

/** Words that belong to a question or remark around the names, never to a name shown on its own. */
const REMARK = new Set(("a an the is are was were does do did can could should would will how what why which when where who and or not than to from for in on at of with " +
  "i you we my your it better best worse worst safer faster slower cheaper easier more less work works working explained guide review really actually").split(" "));
/** Commands that are written in lowercase on purpose. */
const COMMANDS = new Set("npm npx pnpm yarn bun deno pip uv git curl wget grep bash zsh fish vim nano kubectl helm pytest nginx systemd cron ssh scp rsync".split(" "));
const lowered = (name: string): string[] => name.toLowerCase().split(/\s+/);
/** One to three plain words that can stand alone in a large panel. */
const standsAlone = (name: string): boolean => words(name, LIMITS.name) && /^[\p{L}\p{M}\p{N}\s.+#/-]+$/u.test(name) && /\p{L}/u.test(name) &&
  !/\b(?:19|20)\d\d\b/.test(name) && lowered(name).length <= 3 && !lowered(name).some(word => REMARK.has(word));
/**
 * A title that compares two things opens on both names. They come from the
 * title, so this claims nothing new; any doubt about them keeps the plain card.
 */
function opening(drawing: StudioSceneGraphic | null, compared: readonly string[], title: string): StudioSceneGraphic | null {
  if (drawing?.layout !== "card" || compared.length !== 2 || !compared.every(standsAlone)) return drawing;
  // "Debit and credit cards" share a word, so names joined by "and" must be single words.
  if (!/\s(?:vs\.?|versus)\s/i.test(title) && compared.some(name => lowered(name).length > 1)) return drawing;
  // A title starts with a capital, which would leave "password" small beside "Passkey".
  const typed = compared.some(name => COMMANDS.has(lowered(name)[0]!));
  const shown = (name: string) => typed || !/^\p{Ll}+(?![\p{L}\p{N}])/u.test(name) ? name : name.charAt(0).toUpperCase() + name.slice(1);
  return { ...drawing, layout: "versus", items: compared.map(name => ({ name: shown(name), text: "" })) };
}

/**
 * Five drawings in scene order; `sources[i]` is the text scene i may take
 * numbers from, `lines[i]` what it says, `compared` the names the topic title compares.
 */
export function studioSceneGraphics(value: unknown, sources: readonly string[], lines: readonly string[], compared: readonly string[] = [], topicTitle = ""): (StudioSceneGraphic | null)[] {
  const list = Array.isArray(value) && value.length === sources.length ? value : [];
  return sources.map((source, index) => {
    const drawing = ordered(graphic(list[index], new Set(numbers(source))), lines[index] ?? "");
    return index === 0 ? opening(drawing, compared, topicTitle) : drawing;
  });
}
