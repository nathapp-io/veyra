import { useCallback, useEffect, useRef, useState } from "react";
import { TopicPosts } from "./topic-posts";
import { ProductionGuide } from "./production-guide";
import type { Destination, Go } from "./topic-workspace";
import { MediaLibrary } from "./media-library";
import { Narration } from "./narration";
import { formatPostExport } from "./post-export";
import {
  ReviewInstructions,
  ReviewLaunch,
  type ReviewLaunchTarget,
} from "./review-launch";
import { SavedStoryboard } from "./saved-storyboard";
import { StoryboardEditor } from "./storyboard-editor";
import { VideoPreview } from "./video-preview";
import {
  decodeStoryboard,
  encodeStoryboard,
  newStoryboard,
  type Storyboard,
} from "./storyboard";
import { WritingPanel } from "./writing-panel";
import type {
  EditorialState,
  Format,
  OutputKind,
  Result,
  RevisionEntry,
  RevisionView,
  Style,
} from "@veyra/contracts";

/**
 * One output kind's confirmed view, eligible brief selection and request
 * status. `initialized` marks that a successful load already chose the
 * default, so later reloads never silently select a replacement even when
 * the list was previously empty. `blocked` holds a rejected save's text
 * until a successful manual Reload confirms what persisted.
 */
type Slot = {
  view: RevisionView | null;
  selection: string | null;
  initialized: boolean;
  pending: boolean;
  error: string;
  saving: boolean;
  saveError: string;
  blocked: boolean;
  /** The pair a failed or unconfirmed save submitted, for reload recovery. */
  unconfirmed: {
    text: string;
    snapshotId: string;
    edits: number;
  } | null;
};

const EMPTY_SLOT: Slot = {
  view: null,
  selection: null,
  initialized: false,
  pending: false,
  error: "",
  saving: false,
  saveError: "",
  blocked: false,
  unconfirmed: null,
};

/**
 * The editable text and whether it holds edits that were never confirmed. A
 * kind's draft opens empty; a successful save and a confirmed discard both
 * return it to the confirmed head text.
 */
type Draft = {
  draft: string;
  dirty: boolean;
};

const EMPTY_DRAFT: Draft = { draft: "", dirty: false };

/**
 * The Video storyboard editor's local draft. `active` is the storyboard mode
 * beside the plain textarea; `board` is the unsaved storyboard while active and
 * `dirty` marks any change that was never confirmed by a save.
 */
type StoryboardDraft = {
  active: boolean;
  board: Storyboard | null;
  dirty: boolean;
  /** The creator chose plain text for a first script, so scenes stay closed. */
  plain?: boolean;
};

const EMPTY_STORYBOARD: StoryboardDraft = {
  active: false,
  board: null,
  dirty: false,
};

type PanelState = {
  slots: Record<OutputKind, Slot>;
  drafts: Record<OutputKind, Draft>;
  storyboards: Record<OutputKind, StoryboardDraft>;
};

const INITIAL_STATE: PanelState = {
  slots: { Post: { ...EMPTY_SLOT }, Video: { ...EMPTY_SLOT } },
  drafts: { Post: { ...EMPTY_DRAFT }, Video: { ...EMPTY_DRAFT } },
  storyboards: {
    Post: { ...EMPTY_STORYBOARD },
    Video: { ...EMPTY_STORYBOARD },
  },
};

const DISCARD_QUESTION = "Discard the unsaved text?";
const REPLACE_QUESTION = "Replace the unsaved text?";
const SAVE_FAILURE =
  "Could not save the revision. Reload drafts to see what persisted, then save again.";
const TEXT_LIMIT = 4000;
const EXPORT_VERIFY_FAILURE = "Could not verify Post. Reload to retry.";
const EXPORT_LOCAL_FAILURE = "Download failed. Try again.";

/**
 * A download's failure, kept apart because their recoveries differ: a failed
 * verification holds both downloads shut until an explicit manual Reload
 * confirms the head, while a local dispatch failure only invites another
 * explicit click, which verifies fresh on its own.
 */
type ExportError = "" | "verify" | "local";

/** Post and Video are offered independently; Both offers each in turn. */
function offeredKinds(format: Format): OutputKind[] {
  return format === "Both" ? ["Post", "Video"] : [format];
}

/** The newest eligible brief choice; choices arrive newest first. */
function newestChoice(view: RevisionView): string | null {
  let newest: { snapshotId: string; briefVersion: number } | null = null;
  for (const candidate of view.choices) {
    if (newest === null || candidate.briefVersion > newest.briefVersion) {
      newest = candidate;
    }
  }
  return newest?.snapshotId ?? null;
}

/** A later load keeps a selection only while the brief stays eligible. */
function keepSelection(
  selection: string | null,
  view: RevisionView,
): string | null {
  return selection !== null &&
    view.choices.some((choice) => choice.snapshotId === selection)
    ? selection
    : null;
}

/** The confirmed head's text, which is the clean draft baseline. */
function headText(view: RevisionView | null): string {
  return view?.history[0]?.revision.text ?? "";
}

/** The head a save must still replace; null on an empty history. */
function headId(view: RevisionView | null): string | null {
  return view?.history[0]?.revision.id ?? null;
}

/**
 * One saved revision's editorial outcome exactly as the server returned it,
 * with Draft standing in for a revision nobody has reviewed yet.
 */
function editorialLabel(entry: RevisionEntry): string {
  return entry.editorial?.status ?? "Draft";
}

/**
 * A linked evidence warning outranks every recorded status for eligibility:
 * a flagged head leads with Recheck while its recorded outcome stays visible
 * as history. An unflagged head shows that outcome alone.
 */
function headReview(entry: RevisionEntry): {
  primary: string;
  recorded: string | null;
} {
  const outcome = editorialLabel(entry);
  return entry.needsReview
    ? { primary: "Recheck", recorded: outcome }
    : { primary: outcome, recorded: null };
}

function isWellFormedUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/**
 * Mirrors the HTTP boundary's raw text rules before trimming: 1–4000 Unicode
 * code points, not blank, no NUL and well-formed, with internal line breaks
 * preserved.
 */
function validRevisionText(value: string): boolean {
  if (value.includes("\0") || !isWellFormedUnicode(value)) return false;
  const points = Array.from(value).length;
  return points >= 1 && points <= TEXT_LIMIT && value.trim().length > 0;
}

const NOTE_LIMIT = 500;
const STALE_MESSAGE =
  "This review is stale: the saved head changed. Reload drafts to see the current head before deciding.";
const AMBIGUOUS_MESSAGE =
  "The decision could not be confirmed. Reload drafts to see what persisted; no decision is sent again automatically.";

type DecisionStatus = EditorialState["status"];

/** Everything a decision request binds to when its dialog opens. */
type DecisionDialog = {
  topicId: string;
  kind: OutputKind;
  revisionId: string;
  version: number;
  status: DecisionStatus;
  note: string;
};

function validNote(raw: string): boolean {
  return (
    !raw.includes("\0") &&
    isWellFormedUnicode(raw) &&
    raw.trim().length > 0 &&
    Array.from(raw).length <= NOTE_LIMIT
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validEditorial(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value).sort().join(",");
  if (value.status === "In review" || value.status === "Approved") {
    return keys === "status";
  }
  return (
    value.status === "Changes requested" &&
    keys === "note,status" &&
    typeof value.note === "string" &&
    validNote(value.note) &&
    value.note === value.note.trim()
  );
}

function validEntry(value: unknown, topicId: string, kind: OutputKind): boolean {
  if (!isRecord(value) || !isRecord(value.revision)) return false;
  const revision = value.revision;
  return (
    typeof revision.id === "string" &&
    UUID_PATTERN.test(revision.id) &&
    typeof revision.snapshotId === "string" &&
    UUID_PATTERN.test(revision.snapshotId) &&
    revision.topicId === topicId &&
    typeof revision.snapshotId === "string" &&
    revision.kind === kind &&
    Number.isInteger(revision.version) &&
    typeof revision.text === "string" &&
    typeof value.briefVersion === "number" &&
    typeof value.needsReview === "boolean" &&
    (value.editorial === undefined || validEditorial(value.editorial))
  );
}

/** A complete RevisionView for exactly the requested topic and kind. */
function validView(
  value: unknown,
  topicId: string,
  kind: OutputKind,
): value is RevisionView {
  return (
    isRecord(value) &&
    value.topicId === topicId &&
    value.kind === kind &&
    Array.isArray(value.history) &&
    value.history.every((entry) => validEntry(entry, topicId, kind)) &&
    new Set(value.history.map((e) => (e as RevisionEntry).revision.id)).size ===
      value.history.length &&
    new Set(value.history.map((e) => (e as RevisionEntry).revision.version))
      .size === value.history.length &&
    Array.isArray(value.choices) &&
    value.choices.every(
      (option) =>
        isRecord(option) &&
        typeof option.snapshotId === "string" &&
        UUID_PATTERN.test(option.snapshotId) &&
        typeof option.briefVersion === "number",
    )
  );
}

/** The returned head must carry exactly the decision that was submitted. */
function confirmsDecision(
  view: RevisionView,
  sent: DecisionDialog,
  note: string,
): boolean {
  const head = view.history[0];
  if (head === undefined || head.revision.id !== sent.revisionId) return false;
  if (head.revision.version !== sent.version) return false;
  const editorial = head.editorial;
  if (editorial === undefined || editorial.status !== sent.status) return false;
  return sent.status === "Changes requested"
    ? editorial.note === note
    : editorial.note === undefined;
}

function decisionTitle(status: DecisionStatus): string {
  return status === "Changes requested"
    ? "Request changes"
    : status === "Approved"
      ? "Approve revision?"
      : "Send for review?";
}

function decisionLabel(status: DecisionStatus, version: number): string {
  return status === "Changes requested"
    ? "Request changes"
    : status === "Approved"
      ? `Approve r${version}`
      : "Send to review";
}

function withSlot(
  slots: Record<OutputKind, Slot>,
  target: OutputKind,
  update: (slot: Slot) => Slot,
): Record<OutputKind, Slot> {
  const next: Record<OutputKind, Slot> = { ...slots };
  next[target] = update(slots[target]);
  return next;
}

function withSlotState(
  state: PanelState,
  target: OutputKind,
  update: (slot: Slot) => Slot,
): PanelState {
  return { ...state, slots: withSlot(state.slots, target, update) };
}

/**
 * A dirty draft that the creator confirmed discarding returns to the confirmed
 * head text and is clean; a clean draft is left exactly as it is. A discarded
 * submission is no longer an unconfirmed edit, so recovery cannot restore it.
 */
function discardDraft(state: PanelState, target: OutputKind): PanelState {
  if (!state.drafts[target].dirty) return state;
  return withSlotState(
    {
      ...state,
      drafts: {
        ...state.drafts,
        [target]: { draft: headText(state.slots[target].view), dirty: false },
      },
    },
    target,
    (slot) =>
      slot.unconfirmed === null ? slot : { ...slot, unconfirmed: null },
  );
}

/** The valid storyboard at the confirmed Video head, if the head carries one. */
function savedStoryboard(view: RevisionView | null): Storyboard | null {
  const head = view?.history[0];
  if (head === undefined) return null;
  const decoded = decodeStoryboard(head.revision.text);
  return decoded.kind === "storyboard" ? decoded.storyboard : null;
}

/**
 * One saved history entry's storyboard: only a Video revision whose stored
 * text is a valid document decodes, while plain or unreadable text — and
 * every Post revision — stays literal.
 */
function revisionStoryboard(
  kind: OutputKind,
  entry: RevisionEntry,
): Storyboard | null {
  if (kind !== "Video") return null;
  const decoded = decodeStoryboard(entry.revision.text);
  return decoded.kind === "storyboard" ? decoded.storyboard : null;
}

/**
 * The exact document a storyboard save would submit, or null while any scene
 * is invalid, the encoding exceeds its limit or the text would fail the HTTP
 * boundary's own text rules.
 */
function storyboardDocument(board: Storyboard | null): string | null {
  if (board === null) return null;
  const encoded = encodeStoryboard(board);
  if (!encoded.ok) return null;
  return validRevisionText(encoded.text) ? encoded.text : null;
}

/**
 * The clean storyboard for a confirmed view: the saved board, five empty
 * scenes when nothing was ever saved, or none beside a plain text script.
 * `starter` is the style of those empty scenes, null where none are offered.
 */
function cleanStoryboard(
  view: RevisionView | null,
  held: StoryboardDraft,
  starter: Style | null,
): StoryboardDraft {
  const saved = savedStoryboard(view);
  if (saved !== null) return { active: true, board: saved, dirty: false };
  if (view?.history.length === 0 && starter !== null && !held.plain)
    return { active: true, board: newStoryboard(starter), dirty: false };
  return { active: false, board: null, dirty: false, plain: held.plain };
}

/**
 * A successful load hydrates a clean storyboard draft from the confirmed view.
 * Dirty or blocked edits stay exactly as the creator left them.
 */
function hydratedStoryboard(
  target: OutputKind,
  view: RevisionView,
  held: StoryboardDraft,
  keepEdits: boolean,
  starter: Style | null,
): StoryboardDraft {
  if (target !== "Video" || keepEdits) return held;
  return cleanStoryboard(view, held, starter);
}

/** Drop unsaved storyboard edits back to the board the confirmed head carries. */
function discardStoryboard(
  state: PanelState,
  target: OutputKind,
  starter: Style | null,
): PanelState {
  const held = state.storyboards[target];
  if (!held.active || !held.dirty) return state;
  const reset = cleanStoryboard(state.slots[target].view, held, starter);
  return withSlotState(
    {
      ...state,
      storyboards: { ...state.storyboards, [target]: reset },
    },
    target,
    (slot) =>
      slot.unconfirmed === null ? slot : { ...slot, unconfirmed: null },
  );
}

/**
 * One topic's Outputs panel: the offered format controls, the brief selector
 * and plain-text draft on the left, and that kind's confirmed revision history
 * on the right. Each kind keeps its own confirmed view, selection and draft,
 * a late response from an earlier request, kind or topic session is discarded,
 * and a rejected save waits for a manual Reload before it can be retried.
 * Video also carries a storyboard draft, opened explicitly or hydrated from a
 * valid saved Video head.
 */
export function OutputsPanel({
  topicTitle, prerequisite,
  start = "outputs",
  onMotionWarning,
  go,
  topicId,
  format,
  style,
  archived = false,
  onBack,
  onDirtyChange,
}: {
  topicTitle?: string;
  prerequisite?: [Destination,string];
  topicId: string;
  format: Format;
  start?: Destination;
  onMotionWarning?: (message: string) => void;
  go: Go;
  style?: Style;
  /** Whether the topic sits in the archive collection. */
  archived?: boolean;
  onBack: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const offered = offeredKinds(format);
  const [kind, setKind] = useState<OutputKind>(offered.includes("Video") && ["video","media","narration","preview"].includes(start) ? "Video" : offered[0]);
  const [state, setState] = useState<PanelState>(INITIAL_STATE);
  const [comparisonId, setComparisonId] = useState<string | null>(null);
  // A confirmed media assignment or narration selection invalidates the
  // sibling preview snapshot so it reloads without touching editor drafts.
  const stageAudio = useRef<((file: File) => boolean) | null>(null);
  const [previewInputsVersion, setPreviewInputsVersion] = useState(0);
  // A confirmed saved script decision can change cut eligibility, so the
  // preview panel is asked to reread its separate review projection.
  const [previewReviewVersion, setPreviewReviewVersion] = useState(0);
  function previewInputsChanged() {
    setPreviewInputsVersion((version) => version + 1);
  }
  const compareButtonsRef = useRef(new Map<string, HTMLButtonElement>());
  const requestRef = useRef(0);
  // A save belongs to the kind and mounted session that started it.
  const saveTokenRef = useRef(0);
  const sessionRef = useRef(0);
  const savingRef = useRef(false);
  const aliveRef = useRef(true);
  // Counts storyboard edits per kind so recovery can tell whether the creator
  // changed the draft again after a save failed, even if reverted.
  const storyboardEditsRef = useRef<Record<OutputKind, number>>({
    Post: 0,
    Video: 0,
  });
  // A decision write belongs to one topic session; the ref is synchronous.
  const decidingRef = useRef(false);
  const decisionTokenRef = useRef(0);
  const [deciding, setDeciding] = useState<OutputKind | null>(null);
  const [dialog, setDialog] = useState<DecisionDialog | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  function closeDialog() {
    setDialog(null);
    const opener = openerRef.current;
    openerRef.current = null;
    if (opener?.isConnected) opener.focus();
  }
  const [recovery, setRecovery] = useState<Record<OutputKind, string>>({
    Post: "",
    Video: "",
  });
  const recoveryRef = useRef(recovery);
  recoveryRef.current = recovery;

  /**
   * One export attempt at a time across both formats. The ref is synchronous
   * so a second activation before React commits the disabled controls sends
   * nothing; `generation` invalidates an attempt when the creator departs and
   * `token` tells a newer attempt from an abandoned one. The rendered
   * `exportPending` state is what locks Save and every Reload entry point.
   */
  const exportRef = useRef({ generation: 0, token: 0, active: false });
  const [exportPending, setExportPending] = useState(false);
  const [exportError, setExportError] = useState<ExportError>("");
  const exportErrorRef = useRef<ExportError>("");

  /** Record the export failure the creator has to recover from. */
  function noteExportError(next: ExportError) {
    exportErrorRef.current = next;
    setExportError(next);
  }

  /**
   * Drop the in-flight attempt without touching any newer one: the attempt's
   * own completion checks both the generation and its token.
   */
  function abandonExport() {
    exportRef.current.generation += 1;
    exportRef.current.active = false;
    setExportPending(false);
  }

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      // Unmounting abandons any verification still in flight.
      exportRef.current.generation += 1;
      exportRef.current.active = false;
    };
  }, []);

  useEffect(() => {
    setComparisonId(null);
    decisionTokenRef.current += 1;
    decidingRef.current = false;
    setDeciding(null);
    setDialog(null);
    setPreviewReviewVersion(0);
    // Another topic is another export target, so no failure carries over.
    exportRef.current.generation += 1;
    exportRef.current.active = false;
    setExportPending(false);
    exportErrorRef.current = "";
    setExportError("");
  }, [topicId]);

  useEffect(() => {
    if (dialog === null) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Tab") {
        const root = dialogRef.current;
        if (root === null) return;
        const items = Array.from(
          root.querySelectorAll<HTMLElement>("summary, button, textarea"),
        ).filter((el) => !(el as HTMLButtonElement).disabled);
        if (items.length === 0) {
          event.preventDefault();
          return;
        }
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement;
        if (!root.contains(active)) {
          event.preventDefault();
          first.focus();
        } else if (event.shiftKey && active === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
        return;
      }
      if (event.key !== "Escape") return;
      // The decision dialog owns Escape; the parent topic dialog must not cancel.
      event.preventDefault();
      event.stopPropagation();
      if (!decidingRef.current) closeDialog();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [dialog]);

  // An archived topic is only read, so it is never offered empty scenes.
  const starter: Style | null = archived ? null : (style ?? "Color");
  const load = useCallback(
    // Only an explicit Reload may clear a rejected save's recovery block; an
    // automatic load (first mount or kind switch) keeps it until then.
    async (target: OutputKind, manual: boolean) => {
      if (manual && decidingRef.current) return;
      // While an export verification is pending every reload entry point is
      // locked, and the handler may not bypass the rendered lock either.
      if (exportRef.current.active) return;
      const token = requestRef.current + 1;
      requestRef.current = token;
      setState((prev) =>
        withSlotState(prev, target, (slot) => ({
          ...slot,
          pending: true,
          error: "",
        })),
      );
      try {
        const response = await fetch(
          `/api/topics/${encodeURIComponent(topicId)}/outputs/${target}/revisions`,
          { cache: "no-store" },
        );
        // A response belongs to the request that started it and to this
        // mounted topic session; a later request or closed panel supersedes it.
        if (!aliveRef.current || requestRef.current !== token) return;
        if (!response.ok) throw Error("Revisions unavailable");
        const body: Result<RevisionView> = await response.json();
        if (!aliveRef.current || requestRef.current !== token) return;
        if (body.ret !== 0 || !body.data) {
          throw Error("Invalid revisions response");
        }
        const view = body.data;
        // An incomplete view never replaces the confirmed one, manual or not.
        if (!validView(view, topicId, target)) {
          throw Error("Incomplete revisions response");
        }
        if (manual) {
          setRecovery((prev) => ({ ...prev, [target]: "" }));
          // Only a successful manual Post Reload confirms the exported head
          // again; a stale verification block or dispatch failure ends here
          // and nowhere else.
          if (target === "Post") {
            exportErrorRef.current = "";
            setExportError("");
          }
        }
        if (manual && target === "Post") setComparisonId(null);
        setState((prev) => {
          const loaded = prev.slots[target];
          const selection = !loaded.initialized
            ? newestChoice(view)
            : keepSelection(loaded.selection, view);
          const held = prev.drafts[target];
          const heldText = target === "Post"
            ? loaded.blocked || held.dirty
              ? held.draft
              : headText(view)
            : held.draft;
          const heldBoard = prev.storyboards[target];
          const heldDirty = heldBoard.active ? heldBoard.dirty : held.dirty;
          // A lost or uncertain storyboard save is confirmed only when a manual
          // reload returns a head carrying exactly the submitted text on the
          // submitted brief, with the draft left untouched since then.
          const requested = loaded.unconfirmed;
          const returned = view.history[0];
          const recovered =
            manual &&
            target === "Video" &&
            loaded.blocked &&
            requested !== null &&
            returned !== undefined &&
            returned.revision.text === requested.text &&
            returned.revision.snapshotId === requested.snapshotId &&
            selection === requested.snapshotId &&
            storyboardEditsRef.current[target] === requested.edits &&
            heldBoard.active &&
            storyboardDocument(heldBoard.board) === requested.text;
          return {
            slots: withSlot(prev.slots, target, () => ({
              view,
              selection,
              initialized: true,
              pending: false,
              error: "",
              saving: loaded.saving,
              saveError: manual ? "" : loaded.saveError,
              blocked: manual ? false : loaded.blocked,
              unconfirmed: manual ? null : loaded.unconfirmed,
            })),
            drafts: {
              ...prev.drafts,
              [target]: {
                // A Reload keeps whatever the creator holds in the editor. It
                // is clean only when it already matches the confirmed head, as
                // after a save whose response was lost.
                draft: heldText,
                dirty:
                  target === "Post"
                    ? heldText !== headText(view)
                    : heldText === headText(view)
                      ? false
                      : held.dirty,
              },
            },
            storyboards: {
              ...prev.storyboards,
              [target]: recovered
                ? hydratedStoryboard(target, view, heldBoard, false, starter)
                : hydratedStoryboard(
                    target,
                    view,
                    heldBoard,
                    // A retained unconfirmed draft stays through reloads; a
                    // confirmed discard is clean again and hydrates from the
                    // refreshed head even while its retry block remains.
                    heldDirty ||
                      (loaded.blocked && loaded.unconfirmed !== null),
                    starter,
                  ),
            },
          };
        });
      } catch {
        if (!aliveRef.current || requestRef.current !== token) return;
        setState((prev) =>
          withSlotState(prev, target, (slot) => ({
            ...slot,
            pending: false,
            error:
              slot.view === null
                ? "Could not load revisions. Check the API and try again."
                : "Could not refresh revisions. The confirmed history is still shown.",
          })),
        );
      }
    },
    [topicId, starter],
  );

  useEffect(() => {
    void load(kind, false);
  }, [kind, load]);

  const editable = state.drafts[kind];
  const storyboard = state.storyboards[kind];
  const [motionWarning, setMotionWarning] = useState("");
  useEffect(() => {
    onMotionWarning?.(motionWarning);
    return () => onMotionWarning?.("");
  }, [motionWarning, onMotionWarning]);
  const dirty = editable.dirty || storyboard.dirty;

  const dirtyCallback = useRef(onDirtyChange);
  useEffect(() => {
    dirtyCallback.current = onDirtyChange;
  });
  useEffect(() => {
    dirtyCallback.current(dirty);
  }, [dirty]);
  useEffect(() => () => dirtyCallback.current(false), []);

  /** Check outstanding motion work before discarding text edits. */
  function canDiscard(target: OutputKind): boolean {
    const held = state.storyboards[target];
    if (motionWarning && !window.confirm(motionWarning)) return false;
    const dirtyDraft = state.drafts[target].dirty || held.dirty;
    if (!dirtyDraft) return true;
    return window.confirm(DISCARD_QUESTION);
  }

  function selectKind(option: OutputKind) {
    if (option === kind || decidingRef.current) return;
    if (!canDiscard(kind)) return;
    setComparisonId(null);
    // Leaving the kind drops its draft and its in-flight save, so a late
    // response can never change the editor the creator moved to.
    saveTokenRef.current += 1;
    sessionRef.current += 1;
    savingRef.current = false;
    // Leaving the kind also abandons any export verification, so returning
    // cannot restore the old attempt.
    abandonExport();
    setState((prev) => {
      const released = withSlotState(prev, kind, (slot) =>
        slot.saving ? { ...slot, saving: false } : slot,
      );
      return discardStoryboard(discardDraft(released, kind), kind, starter);
    });
    setKind(option);
  }

  function goBack() {
    if (!canDiscard(kind)) return;
    setState((prev) =>
      discardStoryboard(discardDraft(prev, kind), kind, starter),
    );
    // Navigating away abandons any export verification still in flight.
    abandonExport();
    onBack();
  }

  /**
   * Open the storyboard beside the plain Video draft. Nonempty unsaved plain
   * text is only replaced once the creator confirms it.
   */
  function startStoryboard() {
    if (kind !== "Video" || savingRef.current) return;
    if (state.storyboards[kind].active) return;
    const plain = state.drafts[kind];
    if (plain.dirty && plain.draft !== "" && !window.confirm(REPLACE_QUESTION)) {
      return;
    }
    setState((prev) => ({
      ...prev,
      drafts: { ...prev.drafts, [kind]: { draft: "", dirty: false } },
      storyboards: {
        ...prev.storyboards,
        [kind]: {
          active: true,
          board: newStoryboard(style ?? "Color"),
          // Over a saved plain script this is a change. On a first script the
          // scenes are as untouched as when the section opened.
          dirty: state.slots[kind].view?.history.length !== 0,
        },
      },
    }));
  }

  /** Close the empty scenes for a plain text script, asking before losing any. */
  function writePlainText() {
    if (kind !== "Video" || savingRef.current) return;
    if (state.storyboards.Video.dirty && !window.confirm(REPLACE_QUESTION)) {
      return;
    }
    setState((prev) => ({
      ...prev,
      storyboards: {
        ...prev.storyboards,
        Video: { active: false, board: null, dirty: false, plain: true },
      },
    }));
  }

  /** Hold a storyboard edit in the local draft; no revision is written. */
  function editStoryboard(next: Storyboard) {
    if (savingRef.current || state.slots[kind].saving) return;
    storyboardEditsRef.current[kind] += 1;
    setState((prev) => ({
      ...prev,
      storyboards: {
        ...prev.storyboards,
        [kind]: { active: true, board: next, dirty: true },
      },
    }));
  }

  /**
   * Apply an explicit treatment change offered by the preview panel to the
   * unsaved Video storyboard draft. The saved board is not written until the
   * creator saves the revision themselves.
   */
  function changePreviewStyle(next: Style) {
    if (kind !== "Video" || savingRef.current || state.slots.Video.saving) return;
    const held = state.storyboards.Video;
    if (!held.active || held.board === null || held.board.style === next) return;
    editStoryboard({ ...held.board, style: next });
  }

  function selectBrief(snapshotId: string) {
    if (savingRef.current || state.slots[kind].saving) return;
    setState((prev) =>
      withSlotState(prev, kind, (slot) => ({
        ...slot,
        selection: snapshotId === "" ? null : snapshotId,
      })),
    );
  }

  function editDraft(value: string) {
    if (savingRef.current || state.slots[kind].saving) return;
    setState((prev) => ({
      ...prev,
      drafts: {
        ...prev.drafts,
        [kind]: { ...prev.drafts[kind], draft: value, dirty: true },
      },
    }));
  }

  function acceptSuggestion(value: string): boolean {
    if (kind !== "Post" || savingRef.current || state.slots.Post.saving) return false;
    // Read the latest editor value from the live state; typing during a send
    // must participate in the replacement confirmation.
    if (state.drafts.Post.dirty && !window.confirm("Replace the unsaved text?")) return false;
    editDraft(value);
    return true;
  }

  async function saveRevision() {
    // The guard is synchronous: a second activation before React commits the
    // disabled form sends nothing.
    if (savingRef.current || decidingRef.current || exportRef.current.active)
      return;
    const target = kind;
    const slot = state.slots[target];
    const activeBoard = state.storyboards[target];
    const isStoryboard = activeBoard.active;
    const text = isStoryboard
      ? storyboardDocument(activeBoard.board)
      : state.drafts[target].draft;
    const snapshotId = slot.selection;
    if (
      text === null ||
      !validRevisionText(text) ||
      slot.view === null ||
      snapshotId === null ||
      slot.pending ||
      slot.error !== "" ||
      slot.blocked ||
      slot.saving
    ) {
      return;
    }
    // Saving the confirmed head text against its own brief would only
    // duplicate the head, so an unchanged draft sends nothing. This also keeps
    // a repeated activation that lands after the first save settled harmless.
    const head = slot.view.history[0];
    if (
      head !== undefined &&
      text === head.revision.text &&
      snapshotId === head.revision.snapshotId
    ) {
      return;
    }
    const submittedText = text;
    const submittedSnapshot = snapshotId;
    savingRef.current = true;
    const token = saveTokenRef.current + 1;
    saveTokenRef.current = token;
    const session = sessionRef.current;
    const current = () =>
      aliveRef.current &&
      saveTokenRef.current === token &&
      sessionRef.current === session;
    setState((prev) =>
      withSlotState(prev, target, (pending) => ({
        ...pending,
        saving: true,
        saveError: "",
      })),
    );
    try {
      const response = await fetch(
        `/api/topics/${encodeURIComponent(topicId)}/outputs/${target}/revisions`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            snapshotId: submittedSnapshot,
            expectedHeadId: headId(slot.view),
            text: submittedText,
          }),
          cache: "no-store",
        },
      );
      if (!current()) return;
      if (!response.ok) throw Error("Revision save rejected");
      const body: Result<RevisionView> = await response.json();
      if (!current()) return;
      if (body.ret !== 0 || !body.data) {
        throw Error("Invalid revision response");
      }
      const view = body.data;
      // A returned view must describe the captured topic and kind, and a
      // storyboard save is confirmed only by a head carrying exactly the
      // submitted document on the submitted brief.
      if (!validView(view, topicId, target)) {
        throw Error("Uncertain revision response");
      }
      if (isStoryboard) {
        const savedHead = view.history[0];
        if (
          savedHead === undefined ||
          savedHead.revision.text !== submittedText ||
          savedHead.revision.snapshotId !== submittedSnapshot
        ) {
          throw Error("Uncertain storyboard save");
        }
      }
      const confirmed = headText(view);
      const decoded = isStoryboard ? decodeStoryboard(confirmed) : null;
      const savedBoard =
        decoded?.kind === "storyboard" ? decoded.storyboard : activeBoard.board;
      const nextStoryboard: StoryboardDraft =
        isStoryboard && savedBoard !== null
          ? { active: true, board: savedBoard, dirty: false }
          : { active: false, board: null, dirty: false };
      if (target === "Post") setComparisonId(null);
      setState((prev) => ({
        slots: withSlot(prev.slots, target, () => ({
          view,
          selection: keepSelection(prev.slots[target].selection, view),
          initialized: true,
          pending: false,
          error: "",
          saving: false,
          saveError: "",
          blocked: false,
          unconfirmed: null,
        })),
        drafts: isStoryboard
          ? prev.drafts
          : {
              ...prev.drafts,
              [target]: { draft: confirmed, dirty: false },
            },
        storyboards: {
          ...prev.storyboards,
          [target]: nextStoryboard,
        },
      }));
    } catch {
      if (!current()) return;
      setState((prev) => {
        const next = withSlotState(prev, target, (slot) => ({
          ...slot,
          saving: false,
          blocked: true,
          saveError: SAVE_FAILURE,
          unconfirmed: {
            text: submittedText,
            snapshotId: submittedSnapshot,
            edits: storyboardEditsRef.current[target],
          },
        }));
        // An unsuccessful storyboard submission is unconfirmed work even when
        // the board itself was still clean, so navigation must not drop it.
        if (!isStoryboard) return next;
        return {
          ...next,
          storyboards: {
            ...next.storyboards,
            [target]: { ...next.storyboards[target], dirty: true },
          },
        };
      });
    } finally {
      if (current()) savingRef.current = false;
    }
  }

  async function confirmDecision() {
    // Synchronous guard: a repeated confirmation sends nothing.
    if (decidingRef.current || dialog === null) return;
    const sent = dialog;
    if (sent.status === "Changes requested" && !validNote(sent.note)) return;
    const live = state.slots[sent.kind];
    if (
      savingRef.current ||
      sent.kind !== kind ||
      live.saving ||
      live.pending ||
      live.blocked ||
      recovery[sent.kind] !== "" ||
      live.view?.history[0]?.revision.id !== sent.revisionId
    ) {
      setRecovery((prev) => ({ ...prev, [sent.kind]: STALE_MESSAGE }));
      setDialog(null);
      return;
    }
    const note = sent.note.trim();
    decidingRef.current = true;
    const token = decisionTokenRef.current + 1;
    decisionTokenRef.current = token;
    const current = () =>
      aliveRef.current && decisionTokenRef.current === token;
    setDeciding(sent.kind);
    const payload =
      sent.status === "Changes requested"
        ? { revisionId: sent.revisionId, status: sent.status, note }
        : { revisionId: sent.revisionId, status: sent.status };
    let failure = "";
    try {
      const response = await fetch(
        `/api/topics/${encodeURIComponent(sent.topicId)}/outputs/${sent.kind}/decisions`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          cache: "no-store",
        },
      );
      if (!current()) return;
      if (response.status === 409) {
        failure = STALE_MESSAGE;
      } else if (response.status !== 201) {
        failure = AMBIGUOUS_MESSAGE;
      } else {
        const body: unknown = await response.json();
        if (!current()) return;
        if (
          isRecord(body) &&
          body.ret === 0 &&
          validView(body.data, sent.topicId, sent.kind) &&
          confirmsDecision(body.data, sent, note)
        ) {
          const view = body.data;
          setState((prev) =>
            withSlotState(prev, sent.kind, (slot) => ({
              ...slot,
              view,
              selection: keepSelection(slot.selection, view),
            })),
          );
          if (sent.status === "Approved") {
            requestAnimationFrame(() => {
              if (current()) guideRef.current?.focus();
            });
          }
          // The saved Video script decision just changed: refresh the visible
          // cut's review eligibility without queueing another preview.
          if (sent.kind === "Video") {
            setPreviewReviewVersion((version) => version + 1);
          }
        } else {
          failure = AMBIGUOUS_MESSAGE;
        }
      }
    } catch {
      if (!current()) return;
      failure = AMBIGUOUS_MESSAGE;
    }
    if (failure !== "") {
      setRecovery((prev) => ({ ...prev, [sent.kind]: failure }));
    }
    decidingRef.current = false;
    setDeciding(null);
    setDialog(null);
  }

  const locked = deciding !== null;
  const slot = state.slots[kind];
  const headEntry = slot.view?.history[0];
  const comparisonHead = kind === "Post" ? headEntry : undefined;
  const comparisonOlder = kind === "Post" && slot.view !== null
    ? slot.view.history.find((entry) => entry.revision.id === comparisonId && entry.revision.id !== comparisonHead?.revision.id)
    : undefined;
  /** Decisions offered on the saved head alone, never on a blocked head. */
  function decisionOptions(entry: RevisionEntry): DecisionStatus[] {
    if (
      entry.revision.id !== headEntry?.revision.id ||
      entry.needsReview ||
      slot.blocked ||
      recovery[kind] !== ""
    ) {
      return [];
    }
    const status = editorialLabel(entry);
    if (status === "Draft") return ["In review"];
    if (status === "In review") return ["Approved", "Changes requested"];
    return [];
  }
  async function downloadPost(format: "md" | "txt", captured: RevisionEntry) {
    const capturedRevision = captured.revision;
    if (kind !== "Post" || captured.needsReview || captured.editorial?.status !== "Approved") return;
    // One export attempt at a time for both formats: the ref is synchronous,
    // so a second activation before React renders sends nothing.
    if (exportRef.current.active) return;
    // A verification failure holds both downloads shut until an explicit
    // manual Reload confirms the head; a local failure invites another click.
    if (exportErrorRef.current === "verify") return;
    if (
      savingRef.current ||
      decidingRef.current ||
      slot.pending ||
      slot.saving ||
      slot.blocked ||
      slot.error !== "" ||
      recovery.Post !== ""
    ) {
      return;
    }
    exportRef.current.token += 1;
    const token = exportRef.current.token;
    const generation = exportRef.current.generation;
    exportRef.current.active = true;
    setExportPending(true);
    noteExportError("");
    // A completion counts only while this attempt is still the live one and
    // the panel is still mounted; a superseded one never touches any state.
    const current = () =>
      aliveRef.current &&
      exportRef.current.active &&
      exportRef.current.generation === generation &&
      exportRef.current.token === token;
    let checked: RevisionEntry["revision"] | null = null;
    try {
      const response = await fetch(
        `/api/topics/${encodeURIComponent(topicId)}/outputs/Post/revisions`,
        { cache: "no-store" },
      );
      if (!current()) return;
      if (!response.ok) throw Error("Verification read rejected");
      const body: unknown = await response.json();
      if (!current()) return;
      if (!isRecord(body) || body.ret !== 0 || !validView(body.data, topicId, "Post")) {
        throw Error("Invalid verification response");
      }
      const view = body.data;
      if (view.history.length === 0) throw Error("No saved head");
      let previous = Number.POSITIVE_INFINITY;
      for (const entry of view.history) {
        const version = entry.revision.version;
        if (!Number.isSafeInteger(version) || version <= 0 || version >= previous) {
          throw Error("History out of order");
        }
        previous = version;
      }
      const fresh = view.history[0];
      if (
        fresh === undefined ||
        fresh.revision.id !== capturedRevision.id ||
        fresh.revision.version !== capturedRevision.version ||
        fresh.revision.snapshotId !== capturedRevision.snapshotId ||
        fresh.revision.text !== capturedRevision.text ||
        fresh.editorial?.status !== "Approved" ||
        fresh.needsReview
      ) {
        throw Error("Verified head changed");
      }
      checked = fresh.revision;
    } catch {
      if (!current()) return;
      noteExportError("verify");
      exportRef.current.active = false;
      setExportPending(false);
      return;
    }
    // Local file initiation is a separate failure: the object URL is released
    // even when the dispatch throws, and the creator may click again.
    let url: string | null = null;
    try {
      if (checked === null) throw Error("No checked revision");
      const formatter = (window as Window & {
        __veyraPostExportFormatter?: typeof formatPostExport;
      }).__veyraPostExportFormatter ?? formatPostExport;
      const file = formatter(checked, format);
      url = URL.createObjectURL(file.blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = file.filename;
      anchor.click();
    } catch {
      if (current()) noteExportError("local");
    } finally {
      if (url !== null) URL.revokeObjectURL(url);
      if (current()) {
        exportRef.current.active = false;
        setExportPending(false);
      }
    }
  }

  // Save submits a validated storyboard document in storyboard mode and the
  // plain draft text otherwise, with the same eligibility checks in both.
  const saveableText = storyboard.active
    ? storyboardDocument(storyboard.board) !== null
    : validRevisionText(editable.draft);
  const canSave =
    slot.view !== null &&
    slot.selection !== null &&
    !slot.pending &&
    slot.error === "" &&
    !slot.saving &&
    !slot.blocked &&
    !locked &&
    !exportPending &&
    saveableText;

  /**
   * Downloads fail closed: a save, a revisions read, a blocked save, a decision
   * recovery or a standing verification failure all withhold them. Only a
   * local dispatch failure leaves another explicit click available.
   */
  const downloadsDisabled =
    slot.pending ||
    slot.saving ||
    slot.blocked ||
    slot.error !== "" ||
    locked ||
    recovery[kind] !== "" ||
    exportError === "verify";

  /** Every Reload entry point is locked while a verification is pending. */
  const reloadLocked = slot.pending || slot.saving || locked || exportPending;

  const tool = kind === "Video" && ["media","narration","preview"].includes(start) ? start : null;
  const savedScript = headEntry && revisionStoryboard(kind, headEntry);
  const focused = tool && !dirty && savedScript ? tool : undefined;
  const guide = !archived && !dirty && !slot.pending && !slot.error && !slot.blocked &&
    !recovery[kind] && headEntry?.editorial?.status === "Approved" && !headEntry.needsReview;
  const guideRef = useRef<HTMLDivElement>(null);
  return (
    <section data-direct={start !== "outputs" || undefined} data-tool={focused} className="outputs" aria-label="Topic outputs" data-role="outputs">
      <div className="outputs-toolbar">
        <div className="outputs-nav">
          <button type="button" className="secondary" onClick={goBack}>
            Back to topic
          </button>
          <div
            className="outputs-kinds"
            role="group"
            aria-label="Output format"
            data-role="outputs-kinds"
          >
            {offered.map((option) => (
              <button
                key={option}
                type="button"
                className={kind === option ? "selected" : undefined}
                aria-pressed={kind === option}
                disabled={locked}
                onClick={() => selectKind(option)}
              >
                {option}
              </button>
            ))}
          </div>
        </div>
        <button
          type="button"
          className="secondary"
          onClick={() => void load(kind, true)}
          disabled={reloadLocked}
        >
          Reload drafts
        </button>
      </div>

      {guide && headEntry && !tool && (
        <div ref={guideRef} tabIndex={-1} data-role="approval-next">
          {kind === "Post" ?
            <div className="studio-files next-step">
              <strong>Post approved · Revision {headEntry.revision.version}</strong>
              <p>Download the approved post as Markdown or plain text. It stays private until you publish it.</p>
              <div className="outputs-actions">
                <button type="button" className="secondary" onClick={() => document.querySelector<HTMLElement>('[data-role="post-download-actions"] button')?.focus()}>Go to downloads</button>
                {format === "Both" && <button type="button" className="primary" onClick={()=>go("video")}>Continue to storyboard</button>}
              </div>
            </div>
            : savedScript && start === "video" ?
              <ProductionGuide key={headEntry.revision.id} entry={headEntry} board={savedScript} go={go}/>
            : <div className="studio-files next-step">
              <strong>Script approved · Revision {headEntry.revision.version}</strong>
              <p>{savedScript ? "Check narration and visuals, then render and review the finished video." : "Create a five-scene storyboard to prepare your video."}</p>
              <button type="button" className="primary" onClick={()=>go(savedScript ? "generate" : "video")}>{savedScript ? "Show next step" : "Open storyboard"}</button>
            </div>}
        </div>
      )}
      {tool && !savedScript && slot.view && (
        <div className="studio-files" role="status">
          {slot.view.choices.length===0 ? <p>Prepare a brief before starting the storyboard for {tool}.</p> :
          <><p>Save a storyboard in the Video editor below to use {tool}.</p>
          <button type="button" className="primary" onClick={()=>go("video")}>Open storyboard</button></>}
        </div>
      )}

      {slot.error !== "" && (
        <div className="alert panel" role="alert" data-role="outputs-error">
          <p>{slot.error}</p>
          <button
            type="button"
            className="secondary"
            onClick={() => void load(kind, true)}
            disabled={reloadLocked}
          >
            Reload
          </button>
        </div>
      )}
      {recovery[kind] !== "" && (
        <div className="alert panel" role="alert" data-role="decision-error">
          <p>{recovery[kind]}</p>
          <button
            type="button"
            className="secondary"
            onClick={() => void load(kind, true)}
            disabled={reloadLocked}
          >
            Reload
          </button>
        </div>
      )}
      {slot.pending && (
        <p className="info" role="status">
          {slot.view === null ? "Loading revisions…" : "Refreshing revisions…"}
        </p>
      )}

      <div className="outputs-panels">
        <section
          className="outputs-panel"
          data-role="outputs-panel"
          aria-label="Brief and draft"
        >
          <h3>{kind} editor</h3>
          {kind === "Post" && (
            <p className="info" data-role="outputs-post-format">
              {format === "Both" ? "Companion post" : "Standalone"}
            </p>
          )}
          {slot.view !== null &&
            (slot.view.choices.length === 0 ? (
              <p
                className="info outputs-empty"
                data-role="outputs-choices-empty"
              >
                <span>Confirm the brief to start writing.</span>
                {!archived && (prerequisite ?
                  <button type="button" className="secondary" onClick={()=>go(prerequisite[0])}>{prerequisite[1]}</button> :
                  <a href={"/?topic="+encodeURIComponent(topicId)+"&section=brief"} target="_blank" rel="noopener"> Open brief ↗</a>)}
              </p>
            ) : (
              <div className="field">
                <label htmlFor="outputs-brief">Brief</label>
                <select
                  id="outputs-brief"
                  data-role="outputs-brief"
                  value={slot.selection ?? ""}
                  onChange={(event) => selectBrief(event.target.value)}
                  disabled={slot.saving}
                >
                  {slot.selection === null && (
                    <option value="">Select a brief</option>
                  )}
                  {slot.view.choices.map((choice) => (
                    <option key={choice.snapshotId} value={choice.snapshotId}>
                      Brief {choice.briefVersion}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          {kind === "Post" && (
            <WritingPanel
              topicId={topicId}
              snapshotId={slot.selection}
              headId={headId(slot.view)}
              revisionView={slot.view}
              disabled={slot.saving || slot.pending || slot.error !== ""}
              onAccept={acceptSuggestion}
              onDiscard={() => {}}
            />
          )}
          {storyboard.active && storyboard.board !== null ? (
            <StoryboardEditor
              storyboard={storyboard.board}
              disabled={slot.saving}
              onChange={editStoryboard}
              pristine={
                slot.view?.history.length === 0 && !storyboard.dirty ? (
                  <>
                    <p>
                      Fill in each scene below, or let Generate draft write all
                      five.
                    </p>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => go("studio")}
                    >
                      Generate draft
                    </button>
                  </>
                ) : undefined
              }
            />
          ) : kind === "Video" &&
            !archived &&
            slot.view === null &&
            slot.pending ? null : (
            <div className="field">
              <label htmlFor="outputs-draft">Draft</label>
              {kind === "Post" && (
                <p className="info" data-role="outputs-markdown-note">
                  Markdown in plain text
                </p>
              )}
              <textarea
                id="outputs-draft"
                data-role="outputs-draft"
                className="editor"
                rows={8}
                placeholder="Write the revision text"
                value={editable.draft}
                onChange={(event) => editDraft(event.target.value)}
                disabled={slot.saving}
              />
            </div>
          )}
          {slot.saveError !== "" && (
            <div
              className="alert panel"
              role="alert"
              data-role="outputs-save-error"
            >
              <p>{slot.saveError}</p>
              <button
                type="button"
                className="secondary"
                onClick={() => void load(kind, true)}
                disabled={reloadLocked}
              >
                Reload
              </button>
            </div>
          )}
          <div className="outputs-actions">
            <button
              type="button"
              className="primary"
              data-role="outputs-save"
              onClick={() => void saveRevision()}
              disabled={!canSave}
            >
              Save draft
            </button>
            {kind === "Video" && !storyboard.active && (
              <button
                type="button"
                className="secondary"
                data-role="outputs-start-storyboard"
                onClick={startStoryboard}
                disabled={slot.saving || locked}
              >
                Start storyboard
              </button>
            )}
            {kind === "Video" &&
              storyboard.active &&
              !archived &&
              slot.view?.history.length === 0 && (
                <button
                  type="button"
                  className="secondary"
                  onClick={writePlainText}
                  disabled={slot.saving || locked || slot.blocked}
                >
                  Write as plain text instead
                </button>
              )}
            {slot.saving && (
              <p className="info" role="status">
                Saving revision…
              </p>
            )}
          </div>
          {slot.blocked && (
            <p className="info" data-role="outputs-save-blocked">
              Reload drafts to confirm what persisted before saving again.
            </p>
          )}
        </section>

        <section
          className="outputs-panel"
          data-role="outputs-panel"
          aria-label="Revision history"
        >
          <h3>Revision history</h3>
          {slot.view !== null &&
            (slot.view.history.length === 0 ? (
              <p className="info outputs-empty" data-role="outputs-empty">
                No revisions yet.
              </p>
            ) : (
              <ol className="outputs-history" data-role="outputs-history">
                {slot.view.history.map((entry) => {
                  const outcome = editorialLabel(entry);
                  // Only the saved head carries a review region; every row
                  // keeps its own returned status and note.
                  const isHead = entry.revision.id === headEntry?.revision.id;
                  const review = headReview(entry);
                  // A saved Video storyboard shows its scenes read-only in
                  // both places; every other revision stays literal text.
                  const savedBoard = revisionStoryboard(kind, entry);
                  // Only the confirmed, unflagged, undecided Post head ready
                  // for review offers a phone launch; unsaved editor text and
                  // any blocked, failed or flagged state exclude it.
                  const launchTarget: ReviewLaunchTarget | null =
                    kind === "Post" &&
                    isHead &&
                    !slot.pending &&
                    !slot.saving &&
                    !slot.blocked &&
                    slot.error === "" &&
                    recovery[kind] === "" &&
                    !locked &&
                    !entry.needsReview &&
                    entry.editorial?.status === "In review"
                      ? {
                          kind: "Post",
                          topicId,
                          revisionId: entry.revision.id,
                          revisionNumber: entry.revision.version,
                        }
                      : null;
                  return (
                    <li
                      key={entry.revision.id}
                      data-revision-id={entry.revision.id}
                      data-version={entry.revision.version}
                    >
                      <div className="outputs-row-heading">
                        <h4>
                          r{entry.revision.version} · Brief {entry.briefVersion}
                        </h4>
                        {entry.needsReview && (
                          <span className="outputs-review" data-role="needs-review">
                            Needs review
                          </span>
                        )}
                      </div>
                      <span
                        className="outputs-state outputs-entry-status"
                        data-role="entry-status"
                        data-state={outcome}
                      >
                        {outcome}
                      </span>
                      {kind === "Post" && !isHead && (
                        <button
                          type="button"
                          className="secondary outputs-compare-button"
                          ref={(button) => {
                            if (button) compareButtonsRef.current.set(entry.revision.id, button);
                            else compareButtonsRef.current.delete(entry.revision.id);
                          }}
                          onClick={() => setComparisonId(entry.revision.id)}
                        >
                          Compare r{entry.revision.version}
                        </button>
                      )}
                      {isHead ? (
                        // The saved head's text lives inside its review region,
                        // so one revision's text is never rendered twice.
                        <section
                          className="outputs-saved-review"
                          data-role="saved-review"
                          aria-label={`${kind} r${entry.revision.version} Private review`}
                        >
                          <div className="outputs-row-heading">
                            <h5>Private review</h5>
                            <span
                              className="outputs-state"
                              data-role="review-primary"
                              data-state={review.primary}
                            >
                              {review.primary}
                            </span>
                          </div>
                          {savedBoard === null ? (
                            <p className="outputs-text" data-part="revision-text">
                              {entry.revision.text}
                            </p>
                          ) : (
                            <SavedStoryboard storyboard={savedBoard} />
                          )}
                          {savedBoard !== null && (
                            <MediaLibrary
                              autoOpen={focused === "media"}
                              stageAudio={stageAudio}
                              key={`${topicId}:${entry.revision.id}`}
                              topicId={topicId}
                              revisionId={entry.revision.id}
                              style={savedBoard.style}
                              scenes={savedBoard.scenes}
                              onMotionWarning={onMotionWarning ? setMotionWarning : undefined}
                              needsReview={entry.needsReview}
                              archived={archived}
                              onInputsChanged={previewInputsChanged}
                            />
                          )}
                          {savedBoard !== null && (
                            // Keyed by the saved revision: another head is
                            // another audition, so a late answer for the old
                            // one can never reach this panel.
                            <Narration
                              autoOpen={focused === "narration"}
                              stageAudio={(file) => stageAudio.current?.(file) ?? false}
                              key={`${topicId}:${entry.revision.id}:narration`}
                              topicId={topicId}
                              revisionId={entry.revision.id}
                              storyboard={savedBoard}
                              onInputsChanged={previewInputsChanged}
                            />
                          )}
                          {savedBoard !== null && (
                            // Keyed by the saved revision: another head is
                            // another preview, so a late answer for the old
                            // one can never reach this panel.
                            <VideoPreview
                              autoOpen={focused === "preview"}
                              key={`${topicId}:${entry.revision.id}:preview`}
                              topicId={topicId}
                              revisionId={entry.revision.id}
                              revisionNumber={entry.revision.version}
                              scriptStatus={review.primary}
                              storyboard={savedBoard}
                              inputsVersion={previewInputsVersion}
                              reviewVersion={previewReviewVersion}
                              onChangeStyle={changePreviewStyle}
                            />
                          )}
                          <p className="info" data-part="review-brief">
                            {kind} r{entry.revision.version} · Brief{" "}
                            {entry.briefVersion}
                          </p>
                          {review.recorded !== null && (
                            <p className="info" data-role="recorded">
                              Recorded outcome: {review.recorded}
                            </p>
                          )}
                          <ReviewLaunch target={launchTarget} />
                          {kind === "Post" &&
                            isHead &&
                            entry.editorial?.status === "Approved" &&
                            !entry.needsReview && (
                              <div className="outputs-actions" data-role="post-download-actions">
                                <button type="button" className="primary" disabled={downloadsDisabled} onClick={() => void downloadPost("md", entry)}>Markdown</button>
                                <button type="button" className="secondary" disabled={downloadsDisabled} onClick={() => void downloadPost("txt", entry)}>Plain text</button>
                              </div>
                            )}
                          {kind === "Post" && isHead && exportPending && (
                            <p className="info" role="status" data-role="post-export-pending">
                              Verifying the saved Post before download…
                            </p>
                          )}
                          {kind === "Post" && isHead && exportError === "verify" && (
                            <div className="alert panel" role="alert" data-role="post-export-error">
                              <p>{EXPORT_VERIFY_FAILURE}</p>
                              <button
                                type="button"
                                className="secondary"
                                data-role="post-export-reload"
                                onClick={() => void load("Post", true)}
                                disabled={reloadLocked}
                              >
                                Reload
                              </button>
                            </div>
                          )}
                          {kind === "Post" && isHead && exportError === "local" && (
                            <div className="alert panel" role="alert" data-role="post-export-error">
                              <p>{EXPORT_LOCAL_FAILURE}</p>
                            </div>
                          )}
                          {decisionOptions(entry).length > 0 && (
                            <div
                              className="outputs-decisions"
                              data-role="decision-actions"
                            >
                              {decisionOptions(entry).map((status) => (
                                <button
                                  key={status}
                                  type="button"
                                  className={
                                    status === "Changes requested"
                                      ? "secondary"
                                      : "primary"
                                  }
                                  disabled={
                                    locked ||
                                    slot.pending ||
                                    slot.saving ||
                                    slot.error !== ""
                                  }
                                  onClick={(event) => {
                                    openerRef.current = event.currentTarget;
                                    setDialog({
                                      topicId,
                                      kind,
                                      revisionId: entry.revision.id,
                                      version: entry.revision.version,
                                      status,
                                      note: "",
                                    });
                                  }}
                                >
                                  {decisionLabel(status, entry.revision.version)}
                                </button>
                              ))}
                            </div>
                          )}
                          {kind === "Post" && !archived && (
                            <TopicPosts
                              key={topicId}
                              topicId={topicId}
                              status={entry.revision.id + (entry.editorial?.status ?? "")}
                              approved={entry.editorial?.status === "Approved"}
                            />
                          )}
                        </section>
                      ) : savedBoard === null ? (
                        <p className="outputs-text" data-part="revision-text">
                          {entry.revision.text}
                        </p>
                      ) : (
                        <SavedStoryboard storyboard={savedBoard} />
                      )}
                      {entry.editorial?.status === "Changes requested" && (
                        <p className="outputs-note" data-part="review-note">
                          {entry.editorial.note}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ol>
            ))}
          {comparisonOlder !== undefined && comparisonHead !== undefined && (
            <section className="outputs-comparison" data-role="post-comparison" aria-label="Saved Post comparison">
              <div className="outputs-comparison-toolbar">
                <h4>Compare saved Posts</h4>
                <div className="outputs-comparison-actions">
                  <button
                    type="button"
                    className="secondary"
                    data-role="outputs-restore"
                    disabled={slot.selection === null || slot.pending || slot.saving || slot.error !== ""}
                    onClick={() => {
                      if (!canDiscard("Post")) return;
                      setState((prev) => ({
                        ...prev,
                        drafts: {
                          ...prev.drafts,
                          Post: {
                            draft: comparisonOlder.revision.text,
                            dirty: comparisonOlder.revision.text !== headText(prev.slots.Post.view),
                          },
                        },
                      }));
                    }}
                  >Restore as new draft</button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      const selectedId = comparisonId;
                      setComparisonId(null);
                      if (selectedId !== null) compareButtonsRef.current.get(selectedId)?.focus();
                    }}
                  >Close comparison</button>
                </div>
              </div>
              <div className="outputs-comparison-pair">
                {[comparisonOlder, comparisonHead].map((entry) => (
                  <article className="outputs-comparison-side" data-role="comparison-side" key={entry.revision.id}>
                    <div className="outputs-row-heading">
                      <h4>r{entry.revision.version} · Brief {entry.briefVersion}</h4>
                      {entry.needsReview && <span className="outputs-review" data-role="needs-review">Needs review</span>}
                    </div>
                    <p className="outputs-text" data-part="comparison-text">{entry.revision.text}</p>
                  </article>
                ))}
              </div>
            </section>
          )}
        </section>
      </div>
      {dialog !== null && (
        <div className="outputs-dialog-backdrop">
          <div
            ref={dialogRef}
            className="outputs-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="decision-title"
            data-role="decision-dialog"
          >
            <h3 id="decision-title">{decisionTitle(dialog.status)}</h3>
            <p data-part="decision-context">
              <strong>{topicTitle}</strong> · {dialog.kind} r{dialog.version}
              {headEntry && " · Brief "+headEntry.briefVersion}
            </p>
            {headEntry && dialog.kind==="Post" && <p>{headEntry.revision.text.slice(0,160)}{headEntry.revision.text.length>160?"…":""}</p>}
            <details><summary>Topic ID</summary>{dialog.topicId}</details>
            <p className="info">
              Private review only. Nothing is published, scheduled or sent.
              {dialog.kind === "Video" && dialog.status === "Approved" && " This approves the script. You review the rendered video separately."}
            </p>
            {dialog.status === "Changes requested" && (
              <div className="field">
                <label htmlFor="decision-note">Review note</label>
                <textarea
                  id="decision-note"
                  data-role="decision-note"
                  rows={4}
                  autoFocus
                  value={dialog.note}
                  disabled={locked}
                  aria-invalid={!validNote(dialog.note)}
                  onChange={(event) =>
                    setDialog({ ...dialog, note: event.target.value })
                  }
                />
                {!validNote(dialog.note) && (
                  <p className="info" data-role="decision-note-hint">
                    Enter a note of 1 to {NOTE_LIMIT} characters.
                  </p>
                )}
              </div>
            )}
            <div className="outputs-actions">
              <button
                type="button"
                className="secondary"
                disabled={locked}
                onClick={closeDialog}
              >
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                data-role="decision-confirm"
                autoFocus={dialog.status !== "Changes requested"}
                disabled={
                  locked ||
                  (dialog.status === "Changes requested" &&
                    !validNote(dialog.note))
                }
                onClick={() => void confirmDecision()}
              >
                {decisionLabel(dialog.status, dialog.version)}
              </button>
            </div>
            {locked && (
              <p className="info" role="status">
                Recording decision…
              </p>
            )}
          </div>
        </div>
      )}
      {headEntry && <details className="phone-help"><summary>Set up phone review</summary><ReviewInstructions /></details>}
    </section>
  );
}
