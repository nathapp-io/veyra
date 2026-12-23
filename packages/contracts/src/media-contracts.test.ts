import type { MediaAsset, MediaImport, MediaSelection, MediaView, Result } from "./index";

// AC-1 — MediaImport accepts each allowed mime with string fields and literal true approval.
const pngImport: MediaImport = {
  name: "demo.png",
  mime: "image/png",
  base64: "iVBORw0KGgo=",
  approved: true,
  rights: "Original work",
};
const jpegImport: MediaImport = {
  name: "demo.jpg",
  mime: "image/jpeg",
  base64: "/9j/2Q==",
  approved: true,
  rights: "Original work",
};
const wavImport: MediaImport = {
  name: "demo.wav",
  mime: "audio/wav",
  base64: "UklGRg==",
  approved: true,
  rights: "Original work",
};
const mp4Import: MediaImport = {
  name: "demo.mp4",
  mime: "video/mp4",
  base64: "AAAAIGZ0eXA=",
  approved: true,
  rights: "Original work",
};

// AC-2 — every MediaImport field is required in each typed fixture.
// @ts-expect-error name is required.
const pngMissingName: MediaImport = { mime: "image/png", base64: "iVBORw0KGgo=", approved: true, rights: "Original work" };
// @ts-expect-error mime is required.
const pngMissingMime: MediaImport = { name: "demo.png", base64: "iVBORw0KGgo=", approved: true, rights: "Original work" };
// @ts-expect-error base64 is required.
const pngMissingBase64: MediaImport = { name: "demo.png", mime: "image/png", approved: true, rights: "Original work" };
// @ts-expect-error approved is required.
const pngMissingApproved: MediaImport = { name: "demo.png", mime: "image/png", base64: "iVBORw0KGgo=", rights: "Original work" };
// @ts-expect-error rights is required.
const pngMissingRights: MediaImport = { name: "demo.png", mime: "image/png", base64: "iVBORw0KGgo=", approved: true };

// @ts-expect-error name is required.
const jpegMissingName: MediaImport = { mime: "image/jpeg", base64: "/9j/2Q==", approved: true, rights: "Original work" };
// @ts-expect-error mime is required.
const jpegMissingMime: MediaImport = { name: "demo.jpg", base64: "/9j/2Q==", approved: true, rights: "Original work" };
// @ts-expect-error base64 is required.
const jpegMissingBase64: MediaImport = { name: "demo.jpg", mime: "image/jpeg", approved: true, rights: "Original work" };
// @ts-expect-error approved is required.
const jpegMissingApproved: MediaImport = { name: "demo.jpg", mime: "image/jpeg", base64: "/9j/2Q==", rights: "Original work" };
// @ts-expect-error rights is required.
const jpegMissingRights: MediaImport = { name: "demo.jpg", mime: "image/jpeg", base64: "/9j/2Q==", approved: true };

// @ts-expect-error name is required.
const wavMissingName: MediaImport = { mime: "audio/wav", base64: "UklGRg==", approved: true, rights: "Original work" };
// @ts-expect-error mime is required.
const wavMissingMime: MediaImport = { name: "demo.wav", base64: "UklGRg==", approved: true, rights: "Original work" };
// @ts-expect-error base64 is required.
const wavMissingBase64: MediaImport = { name: "demo.wav", mime: "audio/wav", approved: true, rights: "Original work" };
// @ts-expect-error approved is required.
const wavMissingApproved: MediaImport = { name: "demo.wav", mime: "audio/wav", base64: "UklGRg==", rights: "Original work" };
// @ts-expect-error rights is required.
const wavMissingRights: MediaImport = { name: "demo.wav", mime: "audio/wav", base64: "UklGRg==", approved: true };

// @ts-expect-error name is required.
const mp4MissingName: MediaImport = { mime: "video/mp4", base64: "AAAAIGZ0eXA=", approved: true, rights: "Original work" };
// @ts-expect-error mime is required.
const mp4MissingMime: MediaImport = { name: "demo.mp4", base64: "AAAAIGZ0eXA=", approved: true, rights: "Original work" };
// @ts-expect-error base64 is required.
const mp4MissingBase64: MediaImport = { name: "demo.mp4", mime: "video/mp4", approved: true, rights: "Original work" };
// @ts-expect-error approved is required.
const mp4MissingApproved: MediaImport = { name: "demo.mp4", mime: "video/mp4", base64: "AAAAIGZ0eXA=", rights: "Original work" };
// @ts-expect-error rights is required.
const mp4MissingRights: MediaImport = { name: "demo.mp4", mime: "video/mp4", base64: "AAAAIGZ0eXA=", approved: true };

// AC-3 — approval must be the literal true.
// @ts-expect-error approved must be true.
const notApproved: MediaImport = { name: "demo.png", mime: "image/png", base64: "iVBORw0KGgo=", approved: false, rights: "Original work" };

// AC-4 — only the four declared mime types are accepted.
// @ts-expect-error image/svg+xml is not a supported media mime.
const svgImport: MediaImport = { name: "demo.svg", mime: "image/svg+xml", base64: "PHN2Zz4=", approved: true, rights: "Original work" };

// AC-5 — a metadata asset fits the standard Result envelope.
const asset: MediaAsset = {
  id: "A",
  name: "demo.png",
  mime: "image/png",
  size: 8,
  rights: "Original work",
};
const assetResult: Result<MediaAsset> = { ret: 0, data: asset };

// AC-6 — metadata-only assets reject raw bytes in an object literal.
const assetWithBytes: MediaAsset = {
  id: "A",
  name: "demo.png",
  mime: "image/png",
  size: 8,
  rights: "Original work",
  // @ts-expect-error MediaAsset responses are metadata only.
  base64: "iVBORw0KGgo=",
};

// AC-7 — MediaSelection accepts a string asset id or null for each named slot.
const hookSelected: MediaSelection = { slot: "Hook", assetId: "A" };
const setupSelected: MediaSelection = { slot: "Setup", assetId: "A" };
const changeSelected: MediaSelection = { slot: "Change", assetId: "A" };
const resultSelected: MediaSelection = { slot: "Result", assetId: "A" };
const takeawaySelected: MediaSelection = { slot: "Takeaway", assetId: "A" };
const audioSelected: MediaSelection = { slot: "Audio", assetId: "A" };
const hookCleared: MediaSelection = { slot: "Hook", assetId: null };
const setupCleared: MediaSelection = { slot: "Setup", assetId: null };
const changeCleared: MediaSelection = { slot: "Change", assetId: null };
const resultCleared: MediaSelection = { slot: "Result", assetId: null };
const takeawayCleared: MediaSelection = { slot: "Takeaway", assetId: null };
const audioCleared: MediaSelection = { slot: "Audio", assetId: null };

// AC-8 — slots outside the six named media slots are rejected.
// @ts-expect-error Intro is not a named media slot.
const introSelection: MediaSelection = { slot: "Intro", assetId: "A" };

// AC-9 — the complete MediaView fits the standard Result envelope.
const view: MediaView = {
  revisionId: "R",
  assets: [asset],
  slots: {
    Hook: "A",
    Setup: null,
    Change: null,
    Result: null,
    Takeaway: null,
    Audio: null,
  },
};
const viewResult: Result<MediaView> = { ret: 0, data: view };

// AC-10 — MediaView slots must name every named slot.
const missingHook: MediaView = {
  revisionId: "R",
  assets: [asset],
  // @ts-expect-error Hook is a required slot key.
  slots: { Setup: null, Change: null, Result: null, Takeaway: null, Audio: null },
};
const missingSetup: MediaView = {
  revisionId: "R",
  assets: [asset],
  // @ts-expect-error Setup is a required slot key.
  slots: { Hook: "A", Change: null, Result: null, Takeaway: null, Audio: null },
};
const missingChange: MediaView = {
  revisionId: "R",
  assets: [asset],
  // @ts-expect-error Change is a required slot key.
  slots: { Hook: "A", Setup: null, Result: null, Takeaway: null, Audio: null },
};
const missingResult: MediaView = {
  revisionId: "R",
  assets: [asset],
  // @ts-expect-error Result is a required slot key.
  slots: { Hook: "A", Setup: null, Change: null, Takeaway: null, Audio: null },
};
const missingTakeaway: MediaView = {
  revisionId: "R",
  assets: [asset],
  // @ts-expect-error Takeaway is a required slot key.
  slots: { Hook: "A", Setup: null, Change: null, Result: null, Audio: null },
};
const missingAudio: MediaView = {
  revisionId: "R",
  assets: [asset],
  // @ts-expect-error Audio is a required slot key.
  slots: { Hook: "A", Setup: null, Change: null, Result: null, Takeaway: null },
};

void [
  pngImport,
  jpegImport,
  wavImport,
  mp4Import,
  pngMissingName,
  pngMissingMime,
  pngMissingBase64,
  pngMissingApproved,
  pngMissingRights,
  jpegMissingName,
  jpegMissingMime,
  jpegMissingBase64,
  jpegMissingApproved,
  jpegMissingRights,
  wavMissingName,
  wavMissingMime,
  wavMissingBase64,
  wavMissingApproved,
  wavMissingRights,
  mp4MissingName,
  mp4MissingMime,
  mp4MissingBase64,
  mp4MissingApproved,
  mp4MissingRights,
  notApproved,
  svgImport,
  asset,
  assetResult,
  assetWithBytes,
  hookSelected,
  setupSelected,
  changeSelected,
  resultSelected,
  takeawaySelected,
  audioSelected,
  hookCleared,
  setupCleared,
  changeCleared,
  resultCleared,
  takeawayCleared,
  audioCleared,
  introSelection,
  view,
  viewResult,
  missingHook,
  missingSetup,
  missingChange,
  missingResult,
  missingTakeaway,
  missingAudio,
];
