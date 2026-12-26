// US-005 — the paired phone review surface.
// It never stores or logs the pairing secret, never follows a different
// launch or target, freezes feedback positions in milliseconds, requires a
// target-specific confirmation and only shows an outcome after the returned
// projection matches the submitted decision. Every request goes to the same
// origin listener; no third-party code or storage API is used.

const MAX_POSITION_MS = 2_147_483_647;
const MAX_NOTE_CODE_POINTS = 500;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LAUNCH = /^[A-Za-z0-9_-]{22}$/;
const EDITORIAL_STATUSES = new Set([
  "Draft",
  "In review",
  "Approved",
  "Changes requested",
]);
const CUT_BLOCKERS = new Set([
  "archived",
  "superseded",
  "evidence",
  "script",
  "inputs",
  "artifacts",
]);
const EXPIRED_MESSAGE =
  "The review session has ended. Start a new review session on the computer and pair again.";
const CHANGED_MESSAGE =
  "This review session changed. Start a new review session on the computer and pair again.";
const RECOVERY_MESSAGE =
  "The decision could not be confirmed. Reload to check the current state before deciding again.";
const ACK_MISMATCH_MESSAGE =
  "The decision acknowledgement did not match this review. Reload to check the current state before deciding again.";

const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function formatMs(ms) {
  const value = Number.isFinite(ms) && ms > 0 ? Math.floor(ms) : 0;
  const minutes = Math.floor(value / 60000);
  const seconds = Math.floor((value % 60000) / 1000);
  const millis = value % 1000;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

function isWellFormedUnicode(value) {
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
 * Validates a feedback note before the listener is asked anything. A Post
 * note counts code points before trimming; a cut note counts after trimming.
 */
function normalizeNote(raw, countTrimmed) {
  if (typeof raw !== "string") {
    return { ok: false, message: "Enter a note explaining the changes needed." };
  }
  if (raw.includes("\u0000") || !isWellFormedUnicode(raw)) {
    return { ok: false, message: "The note contains an unsupported character." };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: "Enter a note explaining the changes needed." };
  }
  const counted = countTrimmed ? trimmed : raw;
  const points = Array.from(counted).length;
  if (points < 1 || points > MAX_NOTE_CODE_POINTS) {
    return {
      ok: false,
      message: "The note must be between 1 and 500 characters.",
    };
  }
  return { ok: true, note: trimmed };
}

function cleanEditorial(raw) {
  if (!isRecord(raw)) return null;
  if (!EDITORIAL_STATUSES.has(raw.status)) return null;
  if (raw.status === "Changes requested") {
    if (typeof raw.note !== "string" || raw.note.trim().length === 0) return null;
    return { status: raw.status, note: raw.note };
  }
  return { status: raw.status };
}

function cleanDecision(raw) {
  if (raw === null) return null;
  if (!isRecord(raw)) return undefined;
  if (raw.status === "Approved") return { status: "Approved" };
  if (raw.status === "Changes requested") {
    if (typeof raw.note !== "string" || raw.note.trim().length === 0) {
      return undefined;
    }
    if (
      typeof raw.positionMs !== "number" ||
      !Number.isInteger(raw.positionMs) ||
      raw.positionMs < 0 ||
      raw.positionMs > MAX_POSITION_MS
    ) {
      return undefined;
    }
    return {
      status: "Changes requested",
      note: raw.note,
      positionMs: raw.positionMs,
    };
  }
  return undefined;
}

/** Copies only the documented phone fields from one projection. */
function cleanTarget(raw) {
  if (!isRecord(raw)) return null;
  const { kind, topicId, revisionId, version, canDecide, blockedBy } = raw;
  if (kind !== "Post" && kind !== "Video") return null;
  if (typeof topicId !== "string" || !UUID.test(topicId)) return null;
  if (typeof revisionId !== "string" || !UUID.test(revisionId)) return null;
  if (!Number.isSafeInteger(version) || version < 1) return null;
  if (typeof canDecide !== "boolean") return null;

  if (kind === "Post") {
    if (blockedBy !== null && blockedBy !== "evidence") return null;
    if (typeof raw.text !== "string") return null;
    const editorial = cleanEditorial(raw.editorial);
    if (!editorial) return null;
    const expected = blockedBy === null && editorial.status === "In review";
    if (canDecide !== expected) return null;
    return {
      kind,
      topicId,
      revisionId,
      version,
      text: raw.text,
      editorial,
      canDecide,
      blockedBy,
    };
  }

  if (blockedBy !== null && !CUT_BLOCKERS.has(blockedBy)) return null;
  if (typeof raw.jobId !== "string" || !UUID.test(raw.jobId)) return null;
  if (!EDITORIAL_STATUSES.has(raw.scriptStatus)) return null;
  if (blockedBy === "script" && raw.scriptStatus === "Approved") return null;
  const decision = cleanDecision(raw.decision);
  if (decision === undefined) return null;
  const expected = blockedBy === null && decision === null;
  if (canDecide !== expected) return null;
  if (raw.scriptStatus !== "Approved") {
    if (
      blockedBy !== "archived" &&
      blockedBy !== "superseded" &&
      blockedBy !== "evidence" &&
      blockedBy !== "script"
    ) {
      return null;
    }
  }
  return {
    kind,
    topicId,
    revisionId,
    version,
    jobId: raw.jobId,
    scriptStatus: raw.scriptStatus,
    decision,
    canDecide,
    blockedBy,
  };
}

function cleanEnvelope(raw) {
  if (!isRecord(raw)) return null;
  const { launch, expiresAt, target } = raw;
  if (typeof launch !== "string" || !LAUNCH.test(launch)) return null;
  if (typeof expiresAt !== "string") return null;
  const expiresAtMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresAtMs)) return null;
  if (new Date(expiresAtMs).toISOString() !== expiresAt) return null;
  const cleaned = cleanTarget(target);
  if (!cleaned) return null;
  return { launch, expiresAt, expiresAtMs, target: cleaned };
}

function identityOf(target) {
  const base = `${target.kind}:${target.topicId.toLowerCase()}:${target.revisionId.toLowerCase()}`;
  if (target.kind === "Video") {
    return `${base}:${String(target.jobId).toLowerCase()}`;
  }
  return base;
}

function isDecided(projection) {
  if (projection.kind === "Post") {
    return (
      projection.editorial.status === "Approved" ||
      projection.editorial.status === "Changes requested"
    );
  }
  return projection.decision !== null;
}

function decisionMatches(projection, body) {
  if (projection.kind === "Post") {
    if (projection.editorial.status !== body.status) return false;
    if (body.status === "Changes requested") {
      return projection.editorial.note === body.note;
    }
    return true;
  }
  const recorded = projection.decision;
  if (!recorded || recorded.status !== body.status) return false;
  if (body.status === "Changes requested") {
    return (
      recorded.note === body.note && recorded.positionMs === body.positionMs
    );
  }
  return true;
}

function init() {
  const pairingView = document.querySelector('[data-view="pairing"]');
  const sessionView = document.querySelector('[data-view="session"]');
  const pairForm = document.querySelector('[data-role="pair-form"]');
  const pairInput = document.getElementById("pair-code");
  const pairSubmit = document.querySelector('[data-role="pair-submit"]');
  const pairStatus = document.querySelector('[data-role="pair-status"]');

  const reloadButton = document.querySelector('[data-role="reload"]');
  const sessionStatus = document.querySelector('[data-role="session-status"]');
  const targetEl = document.querySelector('[data-role="target"]');
  const revisionEl = document.querySelector('[data-role="revision"]');
  const topicIdEl = document.querySelector('[data-role="topic-id"]');
  const revisionIdEl = document.querySelector('[data-role="revision-id"]');
  const blockerEl = document.querySelector('[data-role="blocker"]');

  const postSection = document.querySelector('[data-role="post-section"]');
  const editorialEl = document.querySelector('[data-role="editorial"]');
  const postTextEl = document.querySelector('[data-role="post-text"]');

  const videoSection = document.querySelector('[data-role="video-section"]');
  const jobIdEl = document.querySelector('[data-role="job-id"]');
  const scriptStatusEl = document.querySelector('[data-role="script-status"]');
  const cutStatusEl = document.querySelector('[data-role="cut-status"]');
  const playerEl = document.querySelector('[data-role="player"]');
  const video = document.querySelector('[data-role="video"]');
  let trackEl = document.querySelector('[data-role="captions"]');
  const playButton = document.querySelector('[data-role="play"]');
  const muteButton = document.querySelector('[data-role="mute"]');
  const captionsButton = document.querySelector('[data-role="captions-toggle"]');
  const seekEl = document.querySelector('[data-role="seek"]');
  const positionEl = document.querySelector('[data-role="position"]');
  const mediaStatusEl = document.querySelector('[data-role="media-status"]');

  const recordedFeedbackEl = document.querySelector(
    '[data-role="recorded-feedback"]',
  );
  const decisionArea = document.querySelector('[data-role="decision-area"]');
  const decisionOutcome = document.querySelector(
    '[data-role="decision-outcome"]',
  );
  const approveButton = document.querySelector('[data-role="approve"]');
  const requestButton = document.querySelector(
    '[data-role="request-changes"]',
  );
  const confirmPanel = document.querySelector('[data-role="confirm"]');
  const confirmTarget = document.querySelector('[data-role="confirm-target"]');
  const changesFields = document.querySelector('[data-role="changes-fields"]');
  const noteInput = document.querySelector('[data-role="note"]');
  const captureRow = document.querySelector('[data-role="capture"]');
  const capturedPosition = document.querySelector(
    '[data-role="captured-position"]',
  );
  const recaptureButton = document.querySelector('[data-role="recapture"]');
  const confirmError = document.querySelector('[data-role="confirm-error"]');
  const confirmSubmit = document.querySelector(
    '[data-role="confirm-submit"]',
  );
  const cancelButton = document.querySelector('[data-role="cancel"]');
  const decisionStatus = document.querySelector(
    '[data-role="decision-status"]',
  );

  const state = {
    paired: false,
    pairing: false,
    expired: false,
    locked: true,
    loading: false,
    submitting: false,
    launch: null,
    expiresAt: null,
    expiresAtMs: 0,
    targetIdentity: null,
    projection: null,
    confirmation: null,
    capturedMs: null,
    draftNote: "",
    media: {
      loaded: false,
      failed: false,
      captionsLoaded: false,
      captionsFailed: false,
      attachedLaunch: null,
    },
    captionsOn: true,
    savedSeekMs: null,
    seq: 0,
    expiryTimer: null,
  };

  // --- shared helpers ------------------------------------------------------

  function setPlayButton(playing) {
    playButton.textContent = playing ? "Pause" : "Play";
    playButton.setAttribute("aria-label", playing ? "Pause video" : "Play video");
  }

  function setCaptions(show) {
    const embedded = trackEl?.track?.cues?.[0]?.id === "veyra-burned-1";
    captionsButton.disabled = embedded;
    captionsButton.textContent = embedded ? "Captions embedded" : "Captions";
    if (embedded) {
      state.captionsOn = true;
      captionsButton.setAttribute("aria-label", "Captions embedded in video");
      captionsButton.setAttribute("aria-pressed", "true");
      trackEl.track.mode = "hidden";
      return;
    }
    state.captionsOn = show;
    captionsButton.setAttribute("aria-pressed", String(show));
    captionsButton.setAttribute("aria-label", show ? "Hide captions" : "Show captions");
    try {
      if (trackEl.track) trackEl.track.mode = show ? "showing" : "disabled";
    } catch {
      // A track element without a media resource has no track yet.
    }
  }

  function resetMedia() {
    state.media = {
      loaded: false,
      failed: false,
      captionsLoaded: false,
      captionsFailed: false,
      attachedLaunch: null,
    };
    state.savedSeekMs = null;
    playerEl.dataset.state = "idle";
    mediaStatusEl.textContent = "";
    seekEl.disabled = true;
    seekEl.max = "0";
    seekEl.value = "0";
    positionEl.textContent = "00:00.000";
    setPlayButton(false);
    try {
      video.pause();
    } catch {
      // A media element without a resource is already stopped.
    }
    try {
      video.removeAttribute("src");
      video.load();
    } catch {
      // Ignore a media element that cannot be reset.
    }
    try {
      trackEl.removeAttribute("src");
      if (trackEl.track) trackEl.track.mode = "disabled";
    } catch {
      // Ignore a missing text track.
    }
    muteButton.setAttribute("aria-pressed", "false");
    setCaptions(true);
  }

  /** A Video decision requires both loaded playback and matching captions. */
  function mediaReady() {
    return (
      state.media.loaded &&
      !state.media.failed &&
      state.media.captionsLoaded &&
      !state.media.captionsFailed
    );
  }

  function baseEligible() {
    const projection = state.projection;
    if (!projection || !state.paired) return false;
    if (state.locked || state.submitting || state.expired) return false;
    if (projection.canDecide !== true || projection.blockedBy !== null) {
      return false;
    }
    if (projection.kind === "Video" && !mediaReady()) {
      return false;
    }
    return true;
  }

  function updateEligibility() {
    const eligible = baseEligible();
    decisionArea.dataset.eligible = eligible ? "true" : "false";
    approveButton.disabled = !eligible;
    requestButton.disabled = !eligible;
    confirmSubmit.disabled = !(
      eligible &&
      state.confirmation !== null &&
      !state.submitting
    );
    recaptureButton.disabled = !(
      state.confirmation === "Changes requested" &&
      state.projection?.kind === "Video" &&
      mediaReady() &&
      !state.locked &&
      !state.submitting
    );
  }

  function updateConfirmTarget() {
    const projection = state.projection;
    if (!projection || state.confirmation === null) {
      confirmTarget.textContent = "";
      return;
    }
    const ids = `topic ${projection.topicId}, revision ${projection.revisionId}`;
    if (projection.kind === "Post") {
      confirmTarget.textContent =
        state.confirmation === "Approved"
          ? `Approve Post revision ${projection.version} (${ids})?`
          : `Request changes to Post revision ${projection.version} (${ids})?`;
      return;
    }
    const base =
      state.confirmation === "Approved"
        ? `Approve Video revision ${projection.version} cut ${projection.jobId} (${ids})`
        : `Request changes to Video revision ${projection.version} cut ${projection.jobId} (${ids})`;
    confirmTarget.textContent =
      state.confirmation === "Changes requested"
        ? `${base} at ${formatMs(state.capturedMs ?? 0)}?`
        : `${base}?`;
  }

  function renderCaptured() {
    const text = formatMs(state.capturedMs ?? 0);
    capturedPosition.textContent = text;
    positionEl.textContent = text;
    if (Number(seekEl.max) > 0) {
      seekEl.value = String(
        Math.min(state.capturedMs ?? 0, Number(seekEl.max)),
      );
    }
    updateConfirmTarget();
  }

  function captureCurrentPosition() {
    try {
      video.pause();
    } catch {
      // Playback could already be stopped.
    }
    const seconds = video.currentTime;
    const ms =
      Number.isFinite(seconds) && seconds > 0
        ? Math.floor(seconds * 1000)
        : 0;
    state.capturedMs = Math.min(Math.max(ms, 0), MAX_POSITION_MS);
    renderCaptured();
  }

  function closeConfirmation({ clearFeedback }) {
    state.confirmation = null;
    confirmPanel.hidden = true;
    confirmError.textContent = "";
    changesFields.hidden = true;
    captureRow.hidden = true;
    if (clearFeedback) {
      state.draftNote = "";
      state.capturedMs = null;
      noteInput.value = "";
      capturedPosition.textContent = "00:00.000";
    }
    updateEligibility();
  }

  function applySavedFeedbackSeek(ms) {
    state.savedSeekMs = ms;
    if (!state.media.loaded) return;
    const seconds = Math.max(0, ms) / 1000;
    try {
      video.currentTime = seconds;
    } catch {
      // A media element still loading accepts the seek on ready.
    }
    positionEl.textContent = formatMs(ms);
    if (Number(seekEl.max) > 0) {
      seekEl.value = String(Math.min(ms, Number(seekEl.max)));
    }
  }

  function updatePositionFromVideo() {
    const seconds = video.currentTime;
    const ms =
      Number.isFinite(seconds) && seconds > 0
        ? Math.floor(seconds * 1000)
        : 0;
    positionEl.textContent = formatMs(ms);
    if (Number(seekEl.max) > 0) {
      seekEl.value = String(Math.min(ms, Number(seekEl.max)));
    }
  }

  // --- rendering -----------------------------------------------------------

  function renderProjection(projection) {
    state.projection = projection;
    targetEl.hidden = false;
    targetEl.dataset.kind = projection.kind;
    revisionEl.textContent = `${projection.kind} revision ${projection.version}`;
    topicIdEl.textContent = `Topic ${projection.topicId}`;
    revisionIdEl.textContent = `Revision ${projection.revisionId}`;
    blockerEl.textContent =
      projection.blockedBy === null
        ? "No blocker"
        : `Blocked by: ${projection.blockedBy}`;
    blockerEl.dataset.blocked = projection.blockedBy === null ? "false" : "true";

    let recordedStatus = null;

    if (projection.kind === "Post") {
      postSection.hidden = false;
      videoSection.hidden = true;
      postTextEl.textContent = projection.text;
      editorialEl.textContent = `Editorial: ${projection.editorial.status}`;
      editorialEl.dataset.status = projection.editorial.status;
      jobIdEl.textContent = "";
      scriptStatusEl.textContent = "";
      scriptStatusEl.dataset.status = "";
      cutStatusEl.textContent = "";
      cutStatusEl.dataset.status = "";
      if (projection.editorial.status === "Changes requested") {
        recordedStatus = "Changes requested";
        recordedFeedbackEl.textContent = `Recorded feedback: ${projection.editorial.note}`;
        recordedFeedbackEl.hidden = false;
      } else {
        if (projection.editorial.status === "Approved") {
          recordedStatus = "Approved";
        }
        recordedFeedbackEl.textContent = "";
        recordedFeedbackEl.hidden = true;
      }
    } else {
      postSection.hidden = true;
      videoSection.hidden = false;
      postTextEl.textContent = "";
      editorialEl.textContent = "";
      editorialEl.dataset.status = "";
      jobIdEl.textContent = `Cut job ${projection.jobId}`;
      scriptStatusEl.textContent = `Script: ${projection.scriptStatus}`;
      scriptStatusEl.dataset.status = projection.scriptStatus;
      if (projection.decision === null) {
        cutStatusEl.textContent = "Cut: undecided";
        cutStatusEl.dataset.status = "undecided";
        recordedFeedbackEl.textContent = "";
        recordedFeedbackEl.hidden = true;
        state.savedSeekMs = null;
      } else if (projection.decision.status === "Approved") {
        recordedStatus = "Approved";
        cutStatusEl.textContent = "Cut: Approved";
        cutStatusEl.dataset.status = "Approved";
        recordedFeedbackEl.textContent = "";
        recordedFeedbackEl.hidden = true;
        state.savedSeekMs = null;
      } else {
        recordedStatus = "Changes requested";
        cutStatusEl.textContent = `Cut: Changes requested at ${formatMs(
          projection.decision.positionMs,
        )}`;
        cutStatusEl.dataset.status = "Changes requested";
        recordedFeedbackEl.textContent = `Recorded feedback at ${formatMs(
          projection.decision.positionMs,
        )}: ${projection.decision.note}`;
        recordedFeedbackEl.hidden = false;
      }
      attachMediaIfNeeded(projection);
      if (projection.decision?.status === "Changes requested") {
        applySavedFeedbackSeek(projection.decision.positionMs);
      }
    }

    decisionOutcome.textContent =
      recordedStatus === null
        ? ""
        : projection.kind === "Video" &&
            projection.decision?.status === "Changes requested"
          ? `Recorded decision: Changes requested at ${formatMs(
              projection.decision.positionMs,
            )}`
          : `Recorded decision: ${recordedStatus}`;
    decisionArea.dataset.readonly =
      recordedStatus !== null || projection.canDecide !== true
        ? "true"
        : "false";
    updateEligibility();
  }

  function attachMediaIfNeeded(projection) {
    if (projection.kind !== "Video") return;
    if (state.media.attachedLaunch === state.launch) return;
    attachMedia(state.launch);
  }

  function attachMedia(launch) {
    state.media = {
      loaded: false,
      failed: false,
      captionsLoaded: false,
      captionsFailed: false,
      attachedLaunch: launch,
    };
    playerEl.dataset.state = "loading";
    mediaStatusEl.textContent = "Loading video…";
    seekEl.disabled = true;
    seekEl.max = "0";
    seekEl.value = "0";
    positionEl.textContent = "00:00.000";
    setPlayButton(false);
    // A fresh track element every time makes an explicit same-target Reload
    // reload captions that previously failed or were already loaded.
    const nextTrack = document.createElement("track");
    nextTrack.dataset.role = "captions";
    nextTrack.setAttribute("kind", "captions");
    nextTrack.setAttribute("srclang", "en");
    nextTrack.setAttribute("label", "English captions");
    nextTrack.default = true;
    nextTrack.addEventListener("load", onCaptionsLoad);
    nextTrack.addEventListener("error", onCaptionsError);
    nextTrack.src = `/session/${launch}/captions`;
    if (trackEl && trackEl.parentNode) {
      trackEl.removeEventListener("load", onCaptionsLoad);
      trackEl.removeEventListener("error", onCaptionsError);
      trackEl.replaceWith(nextTrack);
    } else {
      video.appendChild(nextTrack);
    }
    trackEl = nextTrack;
    video.src = `/session/${launch}/video`;
    try {
      video.load();
    } catch {
      // The load starts automatically when a source is assigned.
    }
    setCaptions(true);
  }

  // --- session lifecycle ---------------------------------------------------

  function clearTargetDisplay() {
    resetMedia();
    targetEl.hidden = true;
    targetEl.removeAttribute("data-kind");
    postSection.hidden = true;
    videoSection.hidden = true;
    revisionEl.textContent = "";
    topicIdEl.textContent = "";
    revisionIdEl.textContent = "";
    blockerEl.textContent = "";
    blockerEl.dataset.blocked = "";
    editorialEl.textContent = "";
    editorialEl.dataset.status = "";
    postTextEl.textContent = "";
    jobIdEl.textContent = "";
    scriptStatusEl.textContent = "";
    scriptStatusEl.dataset.status = "";
    cutStatusEl.textContent = "";
    cutStatusEl.dataset.status = "";
    recordedFeedbackEl.textContent = "";
    recordedFeedbackEl.hidden = true;
    decisionOutcome.textContent = "";
    decisionStatus.textContent = "";
    sessionStatus.textContent = "";
    confirmTarget.textContent = "";
    confirmError.textContent = "";
    capturedPosition.textContent = "00:00.000";
    noteInput.value = "";
    confirmPanel.hidden = true;
    changesFields.hidden = true;
    captureRow.hidden = true;
    confirmSubmit.disabled = true;
    approveButton.disabled = true;
    requestButton.disabled = true;
    decisionArea.dataset.eligible = "false";
    decisionArea.dataset.readonly = "true";
    state.projection = null;
    state.targetIdentity = null;
    state.confirmation = null;
    state.capturedMs = null;
    state.draftNote = "";
    state.submitting = false;
    state.loading = false;
  }

  function showPairing(message) {
    pairingView.hidden = false;
    sessionView.hidden = true;
    pairStatus.textContent = message ?? "";
  }

  function showSession() {
    pairingView.hidden = true;
    sessionView.hidden = false;
    pairStatus.textContent = "";
  }

  function clearExpiryTimer() {
    if (state.expiryTimer !== null) {
      clearTimeout(state.expiryTimer);
      state.expiryTimer = null;
    }
  }

  function endSession(message) {
    state.seq += 1;
    clearExpiryTimer();
    state.paired = false;
    state.pairing = false;
    state.expired = true;
    state.locked = true;
    state.loading = false;
    state.submitting = false;
    state.launch = null;
    state.expiresAt = null;
    state.expiresAtMs = 0;
    clearTargetDisplay();
    pairInput.value = "";
    pairSubmit.disabled = false;
    showPairing(message);
  }

  function checkExpiry() {
    if (
      state.paired &&
      state.expiresAtMs > 0 &&
      !(Date.now() < state.expiresAtMs)
    ) {
      endSession(EXPIRED_MESSAGE);
      return true;
    }
    return false;
  }

  function scheduleExpiry() {
    clearExpiryTimer();
    if (!state.paired || !(state.expiresAtMs > 0)) return;
    const remaining = state.expiresAtMs - Date.now();
    if (remaining <= 0) {
      endSession(EXPIRED_MESSAGE);
      return;
    }
    state.expiryTimer = setTimeout(() => {
      state.expiryTimer = null;
      checkExpiry();
      if (state.paired) scheduleExpiry();
    }, Math.min(remaining, 2_147_483_647));
  }

  function applyEnvelope(envelope) {
    if (state.targetIdentity === null) {
      state.targetIdentity = identityOf(envelope.target);
    }
    if (state.expiresAtMs === 0) {
      state.expiresAtMs = envelope.expiresAtMs;
    } else {
      state.expiresAtMs = Math.min(state.expiresAtMs, envelope.expiresAtMs);
    }
    state.expiresAt = new Date(state.expiresAtMs).toISOString();
    state.locked = false;
    state.submitting = false;
    state.loading = false;
    state.expired = false;
    sessionStatus.textContent = "";
    decisionStatus.textContent = "";
    confirmError.textContent = "";
    if (
      state.launch !== null &&
      envelope.target.kind === "Video" &&
      (state.media.failed || state.media.captionsFailed)
    ) {
      // An explicit same-target Reload retries media that failed to load,
      // keeping unsent feedback and the pinned launch intact.
      resetMedia();
    }
    const decided = isDecided(envelope.target);
    renderProjection(envelope.target);
    if (state.confirmation && decided) {
      closeConfirmation({ clearFeedback: true });
    } else if (state.confirmation && envelope.target.canDecide !== true) {
      closeConfirmation({ clearFeedback: false });
    } else if (state.confirmation) {
      noteInput.value = state.draftNote;
      updateConfirmTarget();
    }
    updateEligibility();
    scheduleExpiry();
  }

  function onLoadFailure(
    message = "The review could not be loaded. Reload to try again.",
  ) {
    state.locked = true;
    state.submitting = false;
    state.loading = false;
    sessionStatus.textContent = message;
    updateEligibility();
  }

  async function loadSession() {
    if (!state.paired) return;
    if (checkExpiry()) return;
    const seq = (state.seq += 1);
    state.loading = true;
    sessionStatus.textContent = state.projection
      ? "Reloading the review target…"
      : "Loading the saved review target…";
    let response;
    try {
      response = await fetch("/session", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: { accept: "application/json" },
      });
    } catch {
      if (seq !== state.seq) return;
      onLoadFailure();
      return;
    }
    if (seq !== state.seq) return;
    if (response.status === 401) {
      endSession(EXPIRED_MESSAGE);
      return;
    }
    if (response.status !== 200) {
      onLoadFailure();
      return;
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      if (seq === state.seq) onLoadFailure();
      return;
    }
    if (seq !== state.seq) return;
    const envelope = cleanEnvelope(payload);
    if (!envelope) {
      onLoadFailure();
      return;
    }
    if (state.launch === null) {
      state.launch = envelope.launch;
      state.targetIdentity = identityOf(envelope.target);
      applyEnvelope(envelope);
      return;
    }
    if (
      envelope.launch !== state.launch ||
      identityOf(envelope.target) !== state.targetIdentity
    ) {
      endSession(CHANGED_MESSAGE);
      return;
    }
    applyEnvelope(envelope);
  }

  function lockForRecovery(message) {
    state.locked = true;
    state.submitting = false;
    decisionStatus.textContent = message;
    confirmError.textContent = "";
    updateEligibility();
  }

  // --- pairing -------------------------------------------------------------

  async function submitPair() {
    if (state.pairing) return;
    const code = pairInput.value;
    if (typeof code !== "string" || code.trim().length === 0) {
      pairStatus.textContent = "Enter the pairing code shown in the terminal.";
      pairInput.focus();
      return;
    }
    state.pairing = true;
    pairSubmit.disabled = true;
    pairStatus.textContent = "Pairing…";
    let response;
    try {
      response = await fetch("/pair", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: code.trim() }),
      });
    } catch {
      state.pairing = false;
      pairSubmit.disabled = false;
      pairStatus.textContent =
        "Pairing failed. Check the connection and try again.";
      return;
    }
    state.pairing = false;
    pairSubmit.disabled = false;
    if (response.status === 204) {
      pairInput.value = "";
      pairStatus.textContent = "";
      beginSession();
      return;
    }
    pairInput.value = "";
    if (response.status === 401) {
      pairStatus.textContent =
        "That code was not accepted. Check the code shown in the terminal and try again.";
    } else if (
      response.status === 400 ||
      response.status === 413 ||
      response.status === 415
    ) {
      pairStatus.textContent =
        "The pairing request was not accepted. Check the code and try again.";
    } else {
      pairStatus.textContent =
        "Pairing failed. Check the connection and try again.";
    }
    pairInput.focus();
  }

  function beginSession() {
    state.paired = true;
    state.expired = false;
    state.locked = true;
    state.launch = null;
    state.expiresAt = null;
    state.expiresAtMs = 0;
    clearTargetDisplay();
    showSession();
    loadSession();
  }

  // --- confirmation and decisions -----------------------------------------

  function openConfirmation(status) {
    if (checkExpiry()) return;
    if (state.confirmation !== null || !baseEligible()) return;
    state.confirmation = status;
    confirmPanel.hidden = false;
    confirmError.textContent = "";
    const changes = status === "Changes requested";
    changesFields.hidden = !changes;
    captureRow.hidden = !(changes && state.projection.kind === "Video");
    if (changes) {
      noteInput.value = state.draftNote;
      if (state.projection.kind === "Video") {
        if (state.capturedMs === null) {
          captureCurrentPosition();
        } else {
          renderCaptured();
        }
      }
    }
    updateConfirmTarget();
    updateEligibility();
  }

  async function confirmDecision() {
    if (state.confirmation === null || state.submitting) return;
    if (checkExpiry()) return;
    if (!baseEligible()) return;
    const status = state.confirmation;
    const kind = state.projection.kind;
    let body;
    if (status === "Approved") {
      body = { status: "Approved" };
    } else {
      const normalized = normalizeNote(noteInput.value, kind === "Video");
      if (!normalized.ok) {
        confirmError.textContent = normalized.message;
        return;
      }
      confirmError.textContent = "";
      state.draftNote = noteInput.value;
      if (kind === "Video") {
        if (
          !Number.isInteger(state.capturedMs) ||
          state.capturedMs < 0 ||
          state.capturedMs > MAX_POSITION_MS
        ) {
          captureCurrentPosition();
          if (!Number.isInteger(state.capturedMs)) {
            confirmError.textContent =
              "Capture a playback position before confirming.";
            return;
          }
        }
        body = {
          status: "Changes requested",
          note: normalized.note,
          positionMs: state.capturedMs,
        };
      } else {
        body = { status: "Changes requested", note: normalized.note };
      }
    }
    if (checkExpiry()) return;
    state.submitting = true;
    decisionStatus.textContent = "";
    updateEligibility();
    const seq = (state.seq += 1);
    let response;
    try {
      response = await fetch(`/session/${state.launch}/decision`, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(body),
      });
    } catch {
      if (seq !== state.seq) return;
      lockForRecovery(RECOVERY_MESSAGE);
      return;
    }
    if (seq !== state.seq) return;
    if (response.status === 401) {
      endSession(EXPIRED_MESSAGE);
      return;
    }
    if (response.status === 400) {
      state.submitting = false;
      confirmError.textContent =
        "The decision was not accepted. Check the feedback and try again.";
      updateEligibility();
      return;
    }
    if (response.status !== 200) {
      lockForRecovery(RECOVERY_MESSAGE);
      return;
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      if (seq === state.seq) lockForRecovery(RECOVERY_MESSAGE);
      return;
    }
    if (seq !== state.seq) return;
    const envelope = cleanEnvelope(payload);
    if (!envelope) {
      lockForRecovery(ACK_MISMATCH_MESSAGE);
      return;
    }
    const previous = state.projection;
    if (
      !previous ||
      envelope.launch !== state.launch ||
      identityOf(envelope.target) !== identityOf(previous) ||
      envelope.target.version !== previous.version ||
      !decisionMatches(envelope.target, body)
    ) {
      lockForRecovery(ACK_MISMATCH_MESSAGE);
      return;
    }
    state.expiresAtMs = Math.min(state.expiresAtMs, envelope.expiresAtMs);
    state.expiresAt = new Date(state.expiresAtMs).toISOString();
    state.locked = false;
    state.submitting = false;
    state.confirmation = null;
    state.draftNote = "";
    state.capturedMs = null;
    confirmPanel.hidden = true;
    confirmError.textContent = "";
    changesFields.hidden = true;
    captureRow.hidden = true;
    noteInput.value = "";
    decisionStatus.textContent = "";
    renderProjection(envelope.target);
    scheduleExpiry();
  }

  // --- media wiring --------------------------------------------------------

  function setMediaStatus() {
    if (state.media.failed || state.media.captionsFailed) {
      playerEl.dataset.state = "failed";
      mediaStatusEl.textContent = state.media.failed
        ? "Playback failed. Reload to try again."
        : "Captions failed. Reload to try again.";
      return;
    }
    if (state.media.loaded && state.media.captionsLoaded) {
      playerEl.dataset.state = "ready";
      mediaStatusEl.textContent = "Video ready.";
      return;
    }
    playerEl.dataset.state = "loading";
    mediaStatusEl.textContent = state.media.loaded
      ? "Loading captions…"
      : "Loading video…";
  }

  video.addEventListener("loadedmetadata", () => {
    if (state.media.attachedLaunch !== state.launch || state.media.failed) {
      return;
    }
    if (Number.isFinite(video.duration) && video.duration > 0) {
      seekEl.max = String(Math.max(0, Math.floor(video.duration * 1000)));
      seekEl.disabled = false;
    }
    setCaptions(state.captionsOn);
    updatePositionFromVideo();
  });

  const onReady = () => {
    if (state.media.attachedLaunch !== state.launch || state.media.failed) {
      return;
    }
    if (video.readyState < 2) return;
    if (!state.media.loaded) {
      state.media.loaded = true;
      if (Number.isFinite(video.duration) && video.duration > 0) {
        seekEl.max = String(Math.max(0, Math.floor(video.duration * 1000)));
        seekEl.disabled = false;
      }
      setCaptions(state.captionsOn);
      if (state.savedSeekMs !== null) {
        applySavedFeedbackSeek(state.savedSeekMs);
      } else {
        updatePositionFromVideo();
      }
    }
    setMediaStatus();
    updateEligibility();
  };
  video.addEventListener("loadeddata", onReady);
  video.addEventListener("canplay", onReady);

  video.addEventListener("error", () => {
    if (
      state.media.attachedLaunch === null ||
      state.media.attachedLaunch !== state.launch ||
      state.expired
    ) {
      return;
    }
    state.media.failed = true;
    state.media.loaded = false;
    seekEl.disabled = true;
    setPlayButton(false);
    setMediaStatus();
    updateEligibility();
  });

  const onCaptionsLoad = () => {
    if (
      state.media.attachedLaunch === null ||
      state.media.attachedLaunch !== state.launch ||
      state.media.captionsFailed ||
      state.expired
    ) {
      return;
    }
    state.media.captionsLoaded = true;
    setCaptions(state.captionsOn);
    setMediaStatus();
    updateEligibility();
  };
  const onCaptionsError = () => {
    if (
      state.media.attachedLaunch === null ||
      state.media.attachedLaunch !== state.launch ||
      state.expired
    ) {
      return;
    }
    state.media.captionsFailed = true;
    state.media.captionsLoaded = false;
    setMediaStatus();
    updateEligibility();
  };

  video.addEventListener("play", () => setPlayButton(true));
  video.addEventListener("pause", () => setPlayButton(false));
  video.addEventListener("ended", () => setPlayButton(false));
  video.addEventListener("timeupdate", () => {
    if (state.media.attachedLaunch === null) return;
    updatePositionFromVideo();
  });

  playButton.addEventListener("click", () => {
    if (!state.media.loaded || state.media.failed) return;
    if (video.paused) {
      const attempt = video.play();
      if (attempt && typeof attempt.catch === "function") {
        attempt.catch(() => {});
      }
    } else {
      video.pause();
    }
  });

  muteButton.addEventListener("click", () => {
    video.muted = !video.muted;
    muteButton.setAttribute("aria-pressed", String(video.muted));
  });

  captionsButton.addEventListener("click", () => {
    setCaptions(!state.captionsOn);
  });

  seekEl.addEventListener("input", () => {
    if (!state.media.loaded) return;
    const ms = Number(seekEl.value);
    if (!Number.isFinite(ms)) return;
    const clamped = Math.max(0, ms);
    try {
      video.currentTime = clamped / 1000;
    } catch {
      // A media element that is not ready ignores the seek.
    }
    positionEl.textContent = formatMs(Math.floor(clamped));
  });

  // --- decision controls ---------------------------------------------------

  approveButton.addEventListener("click", () => {
    openConfirmation("Approved");
  });
  requestButton.addEventListener("click", () => {
    openConfirmation("Changes requested");
  });
  noteInput.addEventListener("input", () => {
    state.draftNote = noteInput.value;
    if (confirmError.textContent !== "") confirmError.textContent = "";
  });
  recaptureButton.addEventListener("click", () => {
    if (
      state.confirmation !== "Changes requested" ||
      state.projection?.kind !== "Video" ||
      !state.media.loaded ||
      state.locked ||
      state.submitting
    ) {
      return;
    }
    captureCurrentPosition();
  });
  confirmSubmit.addEventListener("click", () => {
    confirmDecision();
  });
  cancelButton.addEventListener("click", () => {
    if (state.submitting) return;
    closeConfirmation({ clearFeedback: true });
  });
  reloadButton.addEventListener("click", () => {
    if (!state.paired || state.pairing) return;
    if (checkExpiry()) return;
    loadSession();
  });
  pairForm.addEventListener("submit", (event) => {
    event.preventDefault();
    submitPair();
  });

  // --- expiry observation --------------------------------------------------

  window.addEventListener("pageshow", () => {
    if (state.paired) checkExpiry();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.paired) checkExpiry();
  });
  window.addEventListener("online", () => {
    if (state.paired) checkExpiry();
  });
  setInterval(() => {
    if (state.paired) checkExpiry();
  }, 1000);
}

init();
