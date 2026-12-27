import type { StudioSceneGraphic, StudioSceneLayout } from "@veyra/contracts";

/** Smallest and largest number of items each layout can show; the worker enforces the same bounds. */
const LAYOUTS: Record<StudioSceneLayout, readonly [number, number]> = {
  card: [0, 0], grid: [2, 4], steps: [2, 4], inside: [2, 4], ask: [3, 3], "ask-photo": [3, 3],
};
const LIMITS = { title: 40, subtitle: 60, name: 30, text: 60 } as const;

/** Included in the numbered storyboard template the creator consents to. */
export const STUDIO_GRAPHICS_SHAPE = '"sceneGraphics":[{"layout":"grid","title":"...","subtitle":"...","items":[{"name":"...","text":"..."}],"highlight":null}]';
/** Shorter than LIMITS so words stay large on a phone; a slightly longer answer is still drawn. */
const ASKED = { title: 24, subtitle: 36, name: 18, text: 32 } as const;
export const STUDIO_GRAPHICS_GUIDE = ` Return sceneGraphics as exactly five drawings, one per scene in order, that show what that scene says. Each has layout, title (at most ${ASKED.title} characters), subtitle (at most ${ASKED.subtitle}, may be ""), items and highlight. Each item has name (at most ${ASKED.name} characters) and text (at most ${ASKED.text} characters, about five words). These words are read on a phone, so shorter is better. Choose the layout by how the things in the scene relate. "grid" compares 2 to 4 different things: use it whenever a scene contrasts named things, even in several scenes. "steps" is only for 2 to 4 events that happen one after another, because it joins them with arrows; never use it for a comparison or a list. "inside" is only for a whole and its real components, with the whole as the first item and its 1 to 3 parts after it: use it only when the scene says the parts belong to that whole, and never for a different thing with a similar name. "ask" shows a text input, a question and its answer as exactly 3 items whose names are short labels such as "You ask"; "ask-photo" is the same with a picture as the input, described in the first item's text: prefer these two when a scene puts a question to something and gives the reply. "card" shows only a title and subtitle with "items":[]. A wrong relationship is worse than a repeated layout. highlight is the number of the one item to emphasize, counted from 1, or null. Say only what the scene or its sources say, use only numbers that appear there, do not number the items, and do not copy the caption.`;

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const keyed = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
/** Short single-line text the worker can draw: no control, format or separator characters. */
function words(value: unknown, limit: number, empty = false): value is string {
  return typeof value === "string" && value.isWellFormed() && Array.from(value).length <= limit &&
    (empty || value.trim().length > 0) && !/[\p{C}\p{Zl}\p{Zp}]|(?! )\p{Zs}/u.test(value);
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
  const [low, high] = LAYOUTS[layout as StudioSceneLayout];
  if (items.length < low || items.length > high || !words(title, LIMITS.title) || !words(subtitle, LIMITS.subtitle, true)) return null;
  const drawn: { name: string; text: string }[] = [];
  for (const item of items) {
    if (!keyed(item, ["name", "text"]) || !words(item.name, LIMITS.name) || !words(item.text, LIMITS.text, !layout.startsWith("ask"))) return null;
    drawn.push({ name: item.name, text: item.text });
  }
  if ([title, subtitle, ...drawn.flatMap(item => [item.name, item.text])].flatMap(numbers).some(number => !known.has(number))) return null;
  // A wrong highlight only loses its emphasis.
  const marked = Number.isInteger(highlight) && (highlight as number) >= 1 && (highlight as number) <= drawn.length ? highlight as number : null;
  return { layout: layout as StudioSceneLayout, title, subtitle, items: drawn, highlight: marked };
}

/** Five drawings in scene order; `sources[i]` is the text scene i may take numbers from. */
export function studioSceneGraphics(value: unknown, sources: readonly string[]): (StudioSceneGraphic | null)[] {
  const list = Array.isArray(value) && value.length === sources.length ? value : [];
  return sources.map((source, index) => graphic(list[index], new Set(numbers(source))));
}
