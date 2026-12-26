import { useToolEntry } from "./use-tool-entry";
import { useEffect, useRef, useState } from "react";
import type {
  NarrationBeat,
  NarrationState,
  NarrationTake,
  NarrationTarget,
  NarrationView,
  NarrationVoice,
  QueueTake,
  SelectTake,
} from "@veyra/contracts";
import { narrationWav } from "./narration-wav";
import type { Storyboard } from "./storyboard";

/** The five beats a saved storyboard can speak, in scene order. */
const BEATS: readonly NarrationBeat[] = [
  "Hook",
  "Setup",
  "Change",
  "Result",
  "Takeaway",
];

const VOICES: readonly NarrationVoice[] = ["Puck", "Heart", "River", "Cedar", "A3", "C3", "D"];
const TARGETS: readonly NarrationTarget[] = [...BEATS, "Continuous"];
const CASUAL = "chatting with a mate, slightly amused, loose and spontaneous, " +
  "talking quietly right into a studio microphone, dry clean unaccompanied speech.";

/**
 * The fixed voice directions the worker sends to the local model. They are
 * directions for one performance, not a guarantee of an identical speaker
 * across seeds.
 */
const VOICE_DIRECTIONS: Record<NarrationVoice, string> = {
  A3: "A woman " + CASUAL,
  C3: "A man " + CASUAL,
  D: "A woman " + CASUAL + " No reference recording.",
  Puck: "Playful conversational English. Local Kokoro Puck, base speed 1.05.",
  Heart: "Warm conversational English. Local Kokoro Heart, base speed 1.03.",
  River:
    "Adult female speaking conversational English in a clear, warm midrange. " +
    "Lively and matter-of-fact at first, then pleasantly surprised, as if " +
    "sharing a discovery with a close friend.",
  Cedar:
    "Adult male speaking conversational American English, warm lower midrange " +
    "with a little texture. Relaxed, telling a friend what happened, slightly " +
    "amused at the unexpected result.",
};

const RETENTION_NOTICE =
  "Auditions are generated locally by ComfyUI, which retains its own local " +
  "generation history and the generated output files on this machine for " +
  "private review. Nothing is published or sent to a remote service, and " +
  "Veyra does not automatically delete ComfyUI's history or output files.";

const STATE_LABELS: Record<NarrationState, string> = {
  queued: "Queued",
  running: "Running",
  interrupted: "Interrupted",
  failed: "Failed",
  ready: "Ready",
};

const STATE_NAMES: readonly NarrationState[] = [
  "queued",
  "running",
  "interrupted",
  "failed",
  "ready",
];

const UNAVAILABLE_MESSAGE =
  "Narration is unavailable. Refresh to check what is saved; nothing is queued again automatically.";
const REFRESH_MESSAGE =
  "Narration could not be refreshed. The confirmed takes are still shown.";
const QUEUE_CONFLICT_MESSAGE =
  "The audition was refused: the saved revision or its line already changed. Refresh to see what is saved.";
const AMBIGUOUS_MESSAGE =
  "The audition could not be confirmed. Nothing is sent again automatically; refresh to check, then retry only if the take is absent.";
const SELECT_CONFLICT_MESSAGE =
  "That choice was refused: the saved revision or the selection already changed. Refresh to see what is saved.";
const SELECT_AMBIGUOUS_MESSAGE =
  "The choice could not be confirmed. Nothing is sent again automatically; refresh to see what is saved.";
const PLAYBACK_MESSAGE =
  "That recording could not be played in this browser. The other takes are still playable.";

/** The largest seed the worker's 32-bit generator accepts. */
const MAX_SEED = 2147483647;

/** How long one write may stay unanswered before its outcome is uncertain. */
const WRITE_TIMEOUT_MS = 20000;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Phase = "closed" | "loading" | "ready" | "unknown";
type Pending = "" | "load" | "queue" | "select" | "audio";

/** One drafted queue request: the confirmation the creator is about to send. */
type Draft = {
  id: string;
  beat: NarrationTarget;
  voice: NarrationVoice;
  seed: number;
};

/**
 * A queue request whose outcome is uncertain. `checked` marks that a
 * refreshed view confirmed the take is absent, which is what allows an
 * explicit Retry of this exact body.
 */
type Waiting = { body: QueueTake; checked: boolean };

type ReadResult =
  | { kind: "view"; view: NarrationView }
  | { kind: "failed" }
  | { kind: "stale" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every expected key is an own property and nothing else is present. */
function hasExactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  const actual = Object.keys(value);
  return (
    actual.length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

function isNarrationTarget(value: unknown): value is NarrationTarget {
  return (
    typeof value === "string" && (TARGETS as readonly string[]).includes(value)
  );
}

function isNarrationVoice(value: unknown): value is NarrationVoice {
  return (
    typeof value === "string" && (VOICES as readonly string[]).includes(value)
  );
}

function isNarrationState(value: unknown): value is NarrationState {
  return (
    typeof value === "string" &&
    (STATE_NAMES as readonly string[]).includes(value)
  );
}

function isSeed(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_SEED
  );
}

function isCanonicalUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

const TAKE_KEYS = ["id", "revisionId", "beat", "voice", "seed", "state"];

function validTake(value: unknown): value is NarrationTake {
  return (
    isRecord(value) &&
    hasExactKeys(value, "speed" in value ? [...TAKE_KEYS, "speed"] : TAKE_KEYS) &&
    (!("speed" in value) || (typeof value.speed === "number" &&
      Number.isInteger(value.speed) && value.speed >= 75 && value.speed <= 125)) &&
    isCanonicalUuid(value.id) &&
    isCanonicalUuid(value.revisionId) &&
    isNarrationTarget(value.beat) &&
    isNarrationVoice(value.voice) &&
    isSeed(value.seed) &&
    isNarrationState(value.state)
  );
}

/** A complete narration view of one saved revision, and nothing else. */
function validView(value: unknown): value is NarrationView {
  if (!isRecord(value) || !hasExactKeys(value, ["takes", "selected"])) {
    return false;
  }
  if (!Array.isArray(value.takes) || !value.takes.every(validTake)) {
    return false;
  }
  const ids = value.takes.map((take) => (take as NarrationTake).id);
  if (new Set(ids).size !== ids.length) return false;
  const selected = value.selected;
  if (!isRecord(selected) || !hasExactKeys(selected, BEATS)) return false;
  return BEATS.every(
    (beat) => selected[beat] === null || isCanonicalUuid(selected[beat]),
  );
}

/** Parse one narration envelope at status 200, or throw. */
async function readView(response: Response): Promise<NarrationView> {
  if (response.status !== 200) throw Error("Narration request rejected");
  const body: unknown = await response.json();
  if (
    !isRecord(body) ||
    !hasExactKeys(body, ["ret", "data"]) ||
    body.ret !== 0 ||
    !validView(body.data)
  ) {
    throw Error("Invalid narration response");
  }
  return body.data;
}

function narrationUrl(topicId: string, revisionId: string): string {
  return `/api/topics/${encodeURIComponent(topicId)}/outputs/Video/revisions/${encodeURIComponent(revisionId)}/narration`;
}

/** One fresh canonical lowercase UUID, used as the take ID of one request. */
function randomUuid(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** One seed in the worker's range, never the seed it deliberately replaces. */
function randomSeed(avoid: number | null): number {
  const words = new Uint32Array(1);
  let seed = 0;
  do {
    crypto.getRandomValues(words);
    seed = (words[0] ?? 0) % (MAX_SEED + 1);
  } while (avoid !== null && seed === avoid);
  return seed;
}

/** The saved board's exact spoken line for one beat, whitespace included. */
function lineFor(storyboard: Storyboard, beat: NarrationTarget): string {
  if (beat === "Continuous") return storyboard.scenes.map((scene) => scene.line).join(" ");
  const scene = storyboard.scenes[BEATS.indexOf(beat)];
  return scene?.line ?? "";
}

/** How long a write may stay unanswered before it counts as uncertain. */
function writeTimeoutMs(): number {
  const configured = (
    window as Window & { __veyraNarrationTimeoutMs?: unknown }
  ).__veyraNarrationTimeoutMs;
  return typeof configured === "number" &&
    Number.isFinite(configured) &&
    configured > 0
    ? configured
    : WRITE_TIMEOUT_MS;
}

/**
 * Private audition drafting of one saved Video revision. The panel belongs to
 * one revision: it loads only when the creator opens it, drafts one beat from
 * that board's exact saved line, queues it with a fresh request ID and seed,
 * and marks a choice only from a confirmed view. A write whose outcome is
 * uncertain is never resent on its own; the creator refreshes first and may
 * then repeat the identical body, while a deliberate new take uses a new ID
 * and a new seed. Playback is one player at a time, and every temporary URL is
 * released when it is replaced or the panel goes away.
 */
export function Narration({
  autoOpen = false,
  stageAudio,
  topicId,
  revisionId,
  storyboard,
  onInputsChanged,
}: {
  autoOpen?: boolean;
  stageAudio: (file: File) => boolean;
  topicId: string;
  revisionId: string;
  /** The saved board whose beats and exact lines are auditioned. */
  storyboard: Storyboard;
  /** Notify a sibling preview after a confirmed selection change. */
  onInputsChanged?: () => void;
}) {
  const [phase, setPhase] = useState<Phase>("closed");
  const [view, setView] = useState<NarrationView | null>(null);
  const [speed, setSpeed] = useState(100);
  const [beat, setBeat] = useState<NarrationTarget>(autoOpen ? "Continuous" : "Hook");
  const [voice, setVoice] = useState<NarrationVoice>("River");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [pending, setPending] = useState<Pending>("");
  const [problem, setProblem] = useState("");
  const [playbackError, setPlaybackError] = useState("");
  const [playing, setPlaying] = useState<string | null>(null);

  // Synchronous guards: a second activation before React commits sends
  // nothing, and a response from a superseded read or revision is dropped.
  const mountRef = useRef(0);
  const busyRef = useRef<Pending>("");
  const requestRef = useRef(0);
  const queueRef = useRef(0);
  const playRef = useRef(0);
  const draftSeededRef = useRef(false);
  const lastSeedRef = useRef<number | null>(null);
  const previousSeeds = useRef(new Map<string, number>());
  const audioRef = useRef<{ element: HTMLAudioElement; url: string } | null>(
    null,
  );

  const waitingRef = useRef<Waiting | null>(waiting);
  const viewRef = useRef<NarrationView | null>(view);
  const beatRef = useRef<NarrationTarget>(beat);
  const voiceRef = useRef<NarrationVoice>(voice);
  const draftRef = useRef<Draft | null>(draft);
  waitingRef.current = waiting;
  viewRef.current = view;
  beatRef.current = beat;
  voiceRef.current = voice;
  draftRef.current = draft;

  const identity = `${topicId}:${revisionId}`;

  useEffect(() => {
    // Another saved revision is another audition: the previous view, draft
    // and in-flight answers belong to it and are dropped here.
    mountRef.current += 1;
    busyRef.current = "";
    requestRef.current += 1;
    queueRef.current += 1;
    playRef.current += 1;
    draftSeededRef.current = false;
    lastSeedRef.current = null;
    previousSeeds.current.clear();
    setSpeed(100);
    waitingRef.current = null;
    const held = audioRef.current;
    audioRef.current = null;
    if (held !== null) {
      held.element.pause();
      URL.revokeObjectURL(held.url);
    }
    setPhase("closed");
    setView(null);
    viewRef.current = null;
    setDraft(null);
    setWaiting(null);
    setPending("");
    setProblem("");
    setPlaybackError("");
    setPlaying(null);
    setBeat(autoOpen ? "Continuous" : "Hook");
    setVoice("River");
    return () => {
      mountRef.current += 1;
      const current = audioRef.current;
      audioRef.current = null;
      if (current !== null) {
        current.element.pause();
        URL.revokeObjectURL(current.url);
      }
    };
  }, [identity, autoOpen]);

  /** Silence and release the one live player without touching React state. */
  function releaseAudio() {
    const held = audioRef.current;
    audioRef.current = null;
    if (held === null) return;
    held.element.pause();
    URL.revokeObjectURL(held.url);
  }

  /**
   * Draft one queue request and remember the seed it issued, so even after
   * the draft is confirmed or cancelled a deliberate new take excludes it.
   */
  function freshDraft(
    nextBeat: NarrationTarget,
    nextVoice: NarrationVoice,
  ): Draft {
    let seed: number;
    const casual = ["A3", "C3", "D"].includes(nextVoice);
    if (casual || nextBeat === "Continuous") {
      // Start each beat with the same performance settings. Vary repeats only.
      const prior = previousSeeds.current.get(nextVoice + nextBeat) ??
        viewRef.current?.takes.findLast(
          (take) => take.revisionId === revisionId &&
            take.beat === nextBeat && take.voice === nextVoice,
        )?.seed;
      seed = prior === undefined ? (casual ? 187 : 42) : randomSeed(prior);
    } else {
      seed = randomSeed(lastSeedRef.current);
      lastSeedRef.current = seed;
    }
    return { id: randomUuid(), beat: nextBeat, voice: nextVoice, seed };
  }

  function stopAudio() {
    releaseAudio();
    setPlaying(null);
  }

  function updateWaiting(next: Waiting | null) {
    waitingRef.current = next;
    setWaiting(next);
  }

  /** One narration read, adopted only while it is still the newest one. */
  async function loadView(): Promise<ReadResult> {
    const mount = mountRef.current;
    const token = requestRef.current + 1;
    requestRef.current = token;
    const current = () =>
      mountRef.current === mount && requestRef.current === token;
    try {
      const response = await fetch(narrationUrl(topicId, revisionId), {
        cache: "no-store",
      });
      if (!current()) return { kind: "stale" };
      const next = await readView(response);
      if (!current()) return { kind: "stale" };
      return { kind: "view", view: next };
    } catch {
      return current() ? { kind: "failed" } : { kind: "stale" };
    }
  }

  /**
   * Adopt one confirmed view. An uncertain queue request is resolved here: a
   * view that already carries its take ends the wait, while an absent take
   * lets the creator's explicit Retry appear.
   */
  function applyView(next: NarrationView) {
    const previous = viewRef.current;
    viewRef.current = next;
    setView(next);
    setPhase("ready");
    if (
      previous !== null &&
      BEATS.some((beat) => previous.selected[beat] !== next.selected[beat])
    ) {
      onInputsChanged?.();
    }
    const held = waitingRef.current;
    if (held !== null) {
      if (next.takes.some((take) => take.id === held.body.id)) {
        updateWaiting(null);
      } else if (!held.checked) {
        updateWaiting({ body: held.body, checked: true });
      }
    }
    if (!draftSeededRef.current) {
      draftSeededRef.current = true;
      setDraft(freshDraft(beatRef.current, voiceRef.current));
    }
  }

  async function open() {
    if (phase !== "closed" || busyRef.current !== "") return;
    busyRef.current = "load";
    setPhase("loading");
    setPending("load");
    setProblem("");
    const mount = mountRef.current;
    try {
      const result = await loadView();
      if (mountRef.current !== mount) return;
      if (result.kind === "view") applyView(result.view);
      else if (result.kind === "failed") {
        setPhase("unknown");
        setProblem(UNAVAILABLE_MESSAGE);
      }
    } finally {
      if (mountRef.current === mount) {
        busyRef.current = "";
        setPending("");
      }
    }
  }

  async function refreshNarration() {
    if (busyRef.current !== "" || phase === "closed" || phase === "loading") {
      return;
    }
    busyRef.current = "load";
    setPending("load");
    const mount = mountRef.current;
    try {
      const result = await loadView();
      if (mountRef.current !== mount) return;
      if (result.kind === "view") {
        applyView(result.view);
        setProblem("");
      } else if (result.kind === "failed") {
        setProblem(
          viewRef.current === null ? UNAVAILABLE_MESSAGE : REFRESH_MESSAGE,
        );
      }
    } finally {
      if (mountRef.current === mount) {
        busyRef.current = "";
        setPending("");
      }
    }
  }

  /**
   * Send one drafted queue body. The answer decides what is shown: a
   * confirmed view replaces the panel, while a refusal or an uncertain write
   * is refreshed first so no outcome is presented before the server's own.
   */
  async function submit(body: QueueTake) {
    if (busyRef.current !== "") return;
    busyRef.current = "queue";
    setPending("queue");
    setProblem("");
    const mount = mountRef.current;
    const token = queueRef.current + 1;
    queueRef.current = token;
    const current = () =>
      mountRef.current === mount && queueRef.current === token;
    let outcome: "queued" | "rejected" | "uncertain" = "uncertain";
    let next: NarrationView | null = null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), writeTimeoutMs());
    try {
      const response = await fetch(narrationUrl(topicId, revisionId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
        signal: controller.signal,
      });
      if (!current()) return;
      if (response.status === 409) {
        outcome = "rejected";
      } else {
        try {
          next = await readView(response);
          outcome = "queued";
        } catch {
          outcome = "uncertain";
        }
      }
    } catch {
      outcome = "uncertain";
    } finally {
      clearTimeout(timer);
    }
    if (!current()) return;
    try {
      if (outcome === "queued" && next !== null) {
        setDraft(null);
        applyView(next);
        setProblem("");
        return;
      }
      setDraft(null);
      if (outcome === "rejected") {
        // A definitive refusal ends any uncertain queue request: the retry is
        // not offered again and a fresh draft is available immediately.
        updateWaiting(null);
        const result = await loadView();
        if (!current()) return;
        if (result.kind === "view") applyView(result.view);
        setProblem(QUEUE_CONFLICT_MESSAGE);
        return;
      }
      // The take may or may not exist. It is never resent on its own: the
      // refresh says whether it landed, and only an absent take leaves the
      // creator an explicit Retry of this exact body.
      updateWaiting({ body, checked: false });
      const result = await loadView();
      if (!current()) return;
      if (result.kind === "view") applyView(result.view);
      setProblem(AMBIGUOUS_MESSAGE);
    } finally {
      if (mountRef.current === mount) {
        busyRef.current = "";
        setPending("");
      }
    }
  }

  /**
   * Choose one ready take for its beat. A choice is marked only from the
   * server's own view: a refusal or an uncertain write is refreshed first.
   */
  async function choose(take: NarrationTake) {
    if (busyRef.current !== "") return;
    if (take.beat === "Continuous") return;
    const body: SelectTake = {
      beat: take.beat,
      takeId: take.id,
      expected: viewRef.current?.selected[take.beat] ?? null,
    };
    busyRef.current = "select";
    setPending("select");
    setProblem("");
    const mount = mountRef.current;
    let outcome: "selected" | "rejected" | "uncertain" = "uncertain";
    let next: NarrationView | null = null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), writeTimeoutMs());
    try {
      const response = await fetch(`${narrationUrl(topicId, revisionId)}/selection`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
        signal: controller.signal,
      });
      if (mountRef.current !== mount) return;
      if (response.status === 409) {
        outcome = "rejected";
      } else {
        try {
          next = await readView(response);
          outcome = "selected";
        } catch {
          outcome = "uncertain";
        }
      }
    } catch {
      outcome = "uncertain";
    } finally {
      clearTimeout(timer);
    }
    if (mountRef.current !== mount) return;
    try {
      if (outcome === "selected" && next !== null) {
        applyView(next);
        setProblem("");
        return;
      }
      const result = await loadView();
      if (mountRef.current !== mount) return;
      if (result.kind === "view") applyView(result.view);
      setProblem(
        outcome === "rejected"
          ? SELECT_CONFLICT_MESSAGE
          : SELECT_AMBIGUOUS_MESSAGE,
      );
    } finally {
      if (mountRef.current === mount) {
        busyRef.current = "";
        setPending("");
      }
    }
  }

  /**
   * Play one ready take from its own private audio route. Only one player
   * runs at a time and a browser that cannot play the recording leaves every
   * other take available.
   */
  async function play(take: NarrationTake) {
    player.current?.pause();
    const mount = mountRef.current;
    const token = playRef.current + 1;
    playRef.current = token;
    const current = () =>
      mountRef.current === mount && playRef.current === token;
    setPlaybackError("");
    stopAudio();
    const url = `${narrationUrl(topicId, revisionId)}/takes/${encodeURIComponent(take.id)}/audio`;
    let objectUrl: string | null = null;
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (!current()) return;
      if (response.status !== 200) throw Error("Recording unavailable");
      const blob = await response.blob();
      if (!current()) return;
      objectUrl = URL.createObjectURL(blob);
      const element = new Audio();
      element.preload = "none";
      element.src = objectUrl;
      audioRef.current = { element, url: objectUrl };
      element.addEventListener("ended", () => {
        if (audioRef.current?.element === element) stopAudio();
      });
      element.addEventListener("error", () => {
        if (audioRef.current?.element !== element) return;
        stopAudio();
        setPlaybackError(PLAYBACK_MESSAGE);
      });
      await element.play();
      if (!current()) return;
      setPlaying(take.id);
    } catch {
      if (!current()) return;
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
      if (audioRef.current?.url === objectUrl) audioRef.current = null;
      setPlaying(null);
      setPlaybackError(PLAYBACK_MESSAGE);
    }
  }

  async function prepareAudio(take: NarrationTake) {
    if (busyRef.current !== "") return;
    const mount = mountRef.current;
    busyRef.current = "audio";
    setPending("audio");
    setProblem("");
    try {
      const url = narrationUrl(topicId, revisionId) + "/takes/" + take.id + "/audio";
      const response = await fetch(url, { cache: "no-store", redirect: "error" });
      if (response.status !== 200) throw Error("Recording unavailable");
      const file = await narrationWav(await response.arrayBuffer(), take.voice + "-" + take.id + ".wav");
      if (mountRef.current !== mount) return;
      if (!stageAudio(file)) setProblem("Finish the current media import before preparing this recording.");
    } catch {
      if (mountRef.current === mount) setProblem("Could not prepare the WAV. Check playback and the 10 MiB media limit.");
    } finally {
      if (mountRef.current === mount) {
        busyRef.current = "";
        setPending("");
      }
    }
  }

  function confirm() {
    const held = draftRef.current;
    if (held === null || busyRef.current !== "") return;
    previousSeeds.current.set(held.voice + held.beat, held.seed);
    void submit({
      id: held.id,
      beat: held.beat,
      line: lineFor(storyboard, held.beat),
      voice: held.voice,
      seed: held.seed,
      ...(speed === 100 ? {} : { speed }),
    });
  }

  /** Drop the drafted request without writing anything. */
  function cancelDraft() {
    if (busyRef.current !== "") return;
    const held = draftRef.current;
    if (held) previousSeeds.current.set(held.voice + held.beat, held.seed);
    setProblem("");
    setDraft(null);
  }

  /** A deliberate new audition: another request ID and another seed. */
  function newTake() {
    if (busyRef.current !== "") return;
    setProblem("");
    setDraft(freshDraft(beat, voice));
  }

  /**
   * Stop waiting on an uncertain queue request whose refreshed view proved it
   * absent, and draft a fresh take with a new ID and a new seed.
   */
  function abandonWaiting() {
    if (busyRef.current !== "" || waitingRef.current === null) return;
    setProblem("");
    updateWaiting(null);
    setDraft(freshDraft(beat, voice));
  }

  function changeBeat(next: NarrationTarget) {
    if (busyRef.current !== "" || !isNarrationTarget(next)) return;
    setBeat(next);
    const held = draftRef.current;
    if (held !== null) {
      setDraft(freshDraft(next, held.voice));
    }
  }

  function changeVoice(next: NarrationVoice) {
    if (busyRef.current !== "" || !isNarrationVoice(next)) return;
    setVoice(next);
    setSpeed(next === "C3" ? 80 : 100);
    const held = draftRef.current;
    if (held !== null) setDraft(freshDraft(held.beat, next));
  }

  const busy = pending !== "";
  const chosen = view?.selected ?? null;

  const continuous = autoOpen && view?.takes.slice().reverse().find(take =>
    take.beat === "Continuous" && take.state === "ready");
  const seconds = storyboard.scenes.reduce((sum, scene) => sum + scene.seconds, 0);
  const [timing, setTiming] = useState<{id: string; seconds: number} | null>(null);
  const duration = continuous && timing?.id === continuous.id ? timing.seconds : null;
  const player = useRef<HTMLAudioElement>(null);
  useToolEntry(autoOpen, open);

  return (
    <section
      className="narration-panel"
      data-role="narration"
      data-topic-id={topicId}
      data-revision-id={revisionId}
      aria-label="Narration"
    >
      <h5>Narration</h5>
      {phase === "closed" && (
        <button
          type="button"
          className="secondary"
          data-role="narration-open"
          onClick={() => void open()}
          disabled={busy}
        >
          Open narration
        </button>
      )}
      {phase === "loading" && (
        <p className="info" role="status" data-role="narration-pending">
          Loading narration…
        </p>
      )}
      {phase === "unknown" && (
        <div className="alert panel" role="alert" data-role="narration-unknown">
          <p>{problem === "" ? UNAVAILABLE_MESSAGE : problem}</p>
          <button
            type="button"
            className="secondary"
            data-role="narration-refresh"
            onClick={() => void refreshNarration()}
            disabled={busy}
          >
            Refresh
          </button>
        </div>
      )}
      {phase === "ready" && view !== null && (
        <>
          {pending === "load" && (
            <p className="info" role="status" data-role="narration-pending">
              Refreshing narration…
            </p>
          )}
          {pending === "queue" && (
            <p className="info" role="status" data-role="narration-pending">
              Queueing narration…
            </p>
          )}
          {pending === "audio" && (
            <p className="info" role="status">Preparing a WAV for the media import form…</p>
          )}
          {pending === "select" && (
            <p className="info" role="status" data-role="narration-pending">
              Saving narration choice…
            </p>
          )}
          {problem !== "" && (
            <div
              className="alert panel"
              role="alert"
              data-role="narration-problem"
            >
              <p>{problem}</p>
            </div>
          )}
          {playbackError !== "" && (
            <div
              className="alert panel"
              role="alert"
              data-role="narration-playback-error"
            >
              <p>{playbackError}</p>
            </div>
          )}

          {continuous && (
            <div className="studio-files next-step" data-role="ready-narration">
              <strong>{continuous.voice} · {continuous.speed ?? 100}% · All five scenes</strong>
              <h3>Listen to your narration</h3>
              <audio ref={player} controls preload="metadata" aria-label="Continuous narration"
                key={continuous.id}
                src={narrationUrl(topicId, revisionId) + "/takes/" + encodeURIComponent(continuous.id) + "/audio"}
                onPlay={stopAudio}
                onLoadedMetadata={event => {
                  const value = event.currentTarget.duration;
                  if (Number.isFinite(value)) setTiming({id: continuous.id, seconds: value});
                }}/>
              {duration !== null && (
                <p>Recording {duration.toFixed(1)}s · Storyboard {seconds}s</p>
              )}
              {duration !== null && Math.abs(duration - seconds) > 1 &&
                <p className="timing-warning">The recording {duration < seconds ? "ends " + (seconds-duration).toFixed(1) + "s early" : "runs " + (duration-seconds).toFixed(1) + "s over"}. Check scene timings in Storyboard before rendering. Saving changes creates a new revision for review.</p>}
              <p>To use this take, prepare the WAV, confirm rights in the import form, then import it and assign it to Audio.</p>
              <button className="primary" type="button" disabled={busy} onClick={()=>void prepareAudio(continuous)}>Prepare WAV for Media</button>
            </div>
          )}
          <div className="narration-draft" data-role="narration-draft">
            <div className="field">
              <label htmlFor="narration-beat">Beat</label>
              <select
                id="narration-beat"
                data-role="narration-beat"
                value={beat}
                disabled={busy}
                onChange={(event) => changeBeat(event.target.value as NarrationTarget)}
              >
                {TARGETS.map((name) => (
                  <option key={name} value={name}>
                    {name === "Continuous" ? "Continuous · all five beats" : name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="narration-voice">Voice</label>
              <select
                id="narration-voice"
                data-role="narration-voice"
                value={voice}
                disabled={busy}
                onChange={(event) =>
                  changeVoice(event.target.value as NarrationVoice)
                }
              >
                {VOICES.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="narration-speed">Speed · {speed}% of preset</label>
              <input id="narration-speed" data-role="narration-speed" type="range"
                min={75} max={125} step={5} value={speed} disabled={busy}
                onChange={(event) => setSpeed(event.target.valueAsNumber)} />
            </div>
            {beat === "Continuous" && (
              <p className="info">Read all five saved lines in one take. Prepare a WAV for Media after listening. Scene timing stays as saved.</p>
            )}
            {draft !== null && (
              <div
                className="narration-preview"
                data-role="narration-preview"
                data-beat={draft.beat}
                data-voice={draft.voice}
                data-seed={String(draft.seed)}
                aria-label="Narration preview"
              >
                <p>
                  Beat <span data-part="preview-beat">{draft.beat}</span>
                </p>
                <p>
                  Line{" "}
                  <span data-part="preview-line">
                    {lineFor(storyboard, draft.beat)}
                  </span>
                </p>
                <p>
                  Voice <span data-part="preview-voice">{draft.voice}</span>
                </p>
                <p className="info" data-part="preview-direction">
                  {VOICE_DIRECTIONS[draft.voice]}
                </p>
                <p>
                  Seed <span data-part="preview-seed">{draft.seed}</span>
                </p>
                {(draft.voice === "A3" || draft.voice === "C3") && (
                  <p className="info">
                    {draft.voice} requires the synthetic reference recording for {draft.voice === "A3" ? "River" : "Cedar"} in local ComfyUI.
                  </p>
                )}
                <p className="info" data-part="retention-notice">
                  {draft.voice === "Heart" || draft.voice === "Puck"
                    ? "Kokoro runs locally. Veyra stores this private take. Changing the seed alone does not change Kokoro delivery."
                    : RETENTION_NOTICE}
                </p>
                <div className="outputs-actions">
                  <button
                    type="button"
                    className="primary"
                    data-role="narration-confirm"
                    disabled={busy}
                    onClick={confirm}
                  >
                    {autoOpen ? "Queue narration" : "Confirm"}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    data-role="narration-cancel"
                    disabled={busy}
                    onClick={cancelDraft}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {draft === null && waiting === null && (
              <div className="outputs-actions">
                <button
                  type="button"
                  className="secondary"
                  data-role="narration-new"
                  disabled={busy}
                  onClick={newTake}
                >
                  {autoOpen ? "Generate narration" : "New take"}
                </button>
              </div>
            )}
            {waiting !== null && waiting.checked && (
              <div className="outputs-actions">
                <button
                  type="button"
                  className="secondary"
                  data-role="narration-retry"
                  disabled={busy}
                  onClick={() => void submit(waiting.body)}
                >
                  Retry
                </button>
                <button
                  type="button"
                  className="secondary"
                  data-role="narration-abandon"
                  disabled={busy}
                  onClick={abandonWaiting}
                >
                  Abandon request
                </button>
              </div>
            )}
          </div>

          <section
            data-role="narration-selected"
            aria-label="Saved narration choices"
          >
            <h6>Saved choices</h6>
            <ul>
              {BEATS.map((name) => (
                <li
                  key={name}
                  data-role="narration-selection"
                  data-beat={name}
                  data-selected={chosen?.[name] ?? ""}
                >
                  <span data-part="selection-beat">{name}</span>:{" "}
                  <span data-part="selection-take">
                    {chosen?.[name] ?? "Unselected"}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          {view.takes.length === 0 ? (
            <p className="info" data-role="narration-empty">
              No narration takes yet.
            </p>
          ) : (
            <ul data-role="narration-takes">
              {view.takes.map((take) => {
                const reused = take.revisionId !== revisionId;
                const isChosen = take.beat !== "Continuous" && chosen?.[take.beat] === take.id;
                return (
                  <li
                    key={take.id}
                    data-role="narration-take"
                    data-take-id={take.id}
                    data-beat={take.beat}
                    data-state={take.state}
                    data-revision-id={take.revisionId}
                    data-playing={playing === take.id ? "true" : "false"}
                  >
                    <span data-part="take-beat">{take.beat}</span> ·{" "}
                    <span data-part="take-voice">{take.voice}</span> · {take.speed ?? 100}% · seed{" "}
                    <span data-part="take-seed">{take.seed}</span> ·{" "}
                    <span data-part="take-state">
                      {STATE_LABELS[take.state]}
                    </span>
                    {reused && (
                      <>
                        {" "}
                        ·{" "}
                        <span data-part="take-source">
                          Reused from revision {take.revisionId}
                        </span>
                      </>
                    )}
                    {take.state === "ready" && (
                      <>
                        {" "}
                        <button
                          type="button"
                          className="secondary"
                          data-role="narration-play"
                          aria-label={`Play ${take.beat} take ${take.id}`}
                          onClick={() => void play(take)}
                        >
                          Play
                        </button>
                        {take.beat === "Continuous" ? (
                          <button type="button" className="primary" disabled={busy}
                            data-role="narration-wav" onClick={() => void prepareAudio(take)}>
                            {pending === "audio" ? "Preparing…" : "Prepare WAV for Media"}
                          </button>
                        ) : (
                        <button
                          type="button"
                          className="primary"
                          data-role="narration-choose"
                          aria-label={`Choose ${take.beat} take ${take.id}`}
                          disabled={isChosen || busy}
                          onClick={() => void choose(take)}
                        >
                          {isChosen ? "Chosen" : "Choose"}
                        </button>
                        )}
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <div className="outputs-actions">
            <button
              type="button"
              className="secondary"
              data-role="narration-refresh"
              disabled={busy}
              onClick={() => void refreshNarration()}
            >
              Refresh
            </button>
          </div>
        </>
      )}
    </section>
  );
}
