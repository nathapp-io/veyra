import type { AiPair, BrandProfile, OutputKind } from "./index";
export type Network = "facebook" | "instagram" | "x" | "tiktok";
export interface Account {
  id: string;
  brand: string;
  network: Network;
  name: string;
  language: string;
  paused: boolean;
  pauseGeneration?: number;
  restoredIdentity?: string;
}
export interface Source {
  topic: string;
  kind: OutputKind;
  revision: string;
  captionRevision?: string;
}
export interface Variant {
  account: string;
  text: string;
  at: string;
}
export interface Attribution {
  format: "Post" | "Video" | "Unknown";
  hook: "Question" | "Statement" | "Other" | "Unknown";
  promotion: "Organic" | "Paid" | "Unknown";
  definition: "Likes and comments" | "All interactions" | "Unknown";
  costSen?: number;
  completionPercent?: number;
}
export interface Measurement {
  capturedAt?: string;
  details?: Attribution;
  hours: 24 | 168;
  views: number;
  interactions: number;
}
export interface SocialAsset {
  topic: string;
  asset: string;
}
export interface VideoEdit {
  placement?: "auto" | "top" | "bottom";
  ratio: "original" | "9:16" | "1:1" | "16:9";
  fit: "contain" | "cover";
  start: number;
  end: number;
  cover: number;
}
export interface VideoCut extends VideoEdit {
  job: string;
  revision: string;
  digest: string;
  costSen?: number;
}
export interface VideoPreview {
  cut: VideoCut;
  base64: string;
  captions?: string;
}
/** What a setting was made for. Another cut or file starts again. */
interface MediaNote {
  of: string;
}
export interface Delivery extends Variant {
  /** The creator's own choice about the AI label. Absent while Veyra's default holds. */
  label?: MediaNote & { on: boolean; reason?: string };
  /** What an attached image shows. Null when it only decorates. */
  alt?: MediaNote & { text: string | null };
  /** Written and planned by Veyra. `read` is when the creator first dealt with it. */
  auto?: { at: string; read?: string };
  production?: { topic: string; cut?: VideoCut };
  retryable?: true;
  campaign?: string;
  attachment?: SocialAsset;
  id: string;
  plan: string;
  title: string;
  source?: Source;
  state: "draft" | "scheduled" | "paused" | "cancelled" | "recorded";
  remoteId?: string;
  latest?: { at: string; likes?: number; comments?: number };
  dispatch?: {
    approval: string;
    pauseGeneration?: number;
    deadline?: string;
    generation: string;
    state: "queued" | "sending" | "uncertain" | "published";
    identity: string;
    media?: string;
    /** Whether the approved media carries the AI label. */
    label?: boolean;
    upload?: string;
    next: string;
    attempt: string;
    tries: number;
    remote?: string;
  };
  url?: string;
  imported?: boolean;
  metrics: Measurement[];
  history: { at: string; action: string }[];
}
export interface Conversation {
  remoteId?: string;
  postId?: string;
  delivery?: {
    state: "unknown" | "confirmed";
    attempt?: string;
    text: string;
    at: string;
    receipt?: string;
  };
  id: string;
  account: string;
  kind: "comment" | "message";
  text: string;
  reply: string;
  closed: boolean;
}
export interface IdeaProposal {
  title: string;
  rationale: string;
  audience: string;
  sources: string[];
  minutes: number;
  format: "Post" | "Video";
}
export interface SocialIdea {
  id: string;
  account: string;
  batch: string;
  createdAt: string;
  origin: "local" | "model";
  original: IdeaProposal;
  proposal: IdeaProposal;
  editedAt?: string;
  status: "pending" | "accepted" | "rejected";
  decidedAt?: string;
  topic?: string;
  style?: "Color" | "Simple" | "Documentary";
}
export interface IdeaMatch {
  idea: string;
  topic: string;
  title: string;
  archived: boolean;
  exact: boolean;
}
export interface ExperimentPlan {
  account: string;
  name: string;
  format: "Post" | "Video";
  variable: "hook" | "hour";
  baselineHook: "Question" | "Statement";
  baselineHour: number;
  testHour?: number;
  outcome: "Views" | "Interactions per 100 views" | "Video completion";
  definition?: "All interactions" | "Likes and comments";
  hours: 24 | 168;
  target: number;
}
export interface ExperimentSlot {
  post: string;
  at: string;
  copyHash: string;
}
export interface ExperimentCycle {
  registeredAt: string;
  baseline: ExperimentSlot;
  test: ExperimentSlot;
  notes: { at: string; text: string }[];
}
export interface Experiment {
  id: string;
  createdAt: string;
  plan: ExperimentPlan;
  cycles: ExperimentCycle[];
  stopped?: { at: string; reason: string };
}
export interface ExperimentReading {
  value?: number;
  reason?: string;
  invalid?: boolean;
}
export interface ExperimentResult {
  id: string;
  state: "Collecting" | "Inconclusive" | "Baseline higher" | "Test higher";
  reason: string;
  measured: number;
  baselineMedian?: number;
  testMedian?: number;
  medianDifference?: number;
  cycles: {
    baseline: ExperimentReading;
    test: ExperimentReading;
    difference?: number;
  }[];
}
export interface SocialBoard {
  experiments?: Experiment[];
  ideas?: SocialIdea[];
  groups?: { brand: string; name: string; ids: string[] }[];
  charges?: { month: string; amount: number }[];
  version: number;
  brands: string[];
  accounts: Account[];
  posts: Delivery[];
  inbox: Conversation[];
}
export interface SocialView extends SocialBoard {
  productionTitles?: Record<string, string>;
  results?: ExperimentResult[];
  matches?: IdeaMatch[];
  live?: boolean;
  durable: boolean;
  model?: AiPair;
  stale: string[];
}
export type SocialChange =
  | { op: "startExperiment"; plan: ExperimentPlan }
  | { op: "addCycle"; id: string; baseline: string; test: string }
  | { op: "noteCycle"; id: string; cycle: number; text: string }
  | { op: "stopExperiment"; id: string; reason: string }
  | {
      op: "propose";
      account: string;
      seed: string;
      audience: string;
      response?: string;
    }
  | { op: "editIdea"; id: string; proposal: IdeaProposal }
  | { op: "rejectIdea"; id: string }
  | { op: "acceptIdea"; id: string; style?: "Color" | "Simple" | "Documentary" }
  | { op: "brand"; name: string }
  | {
      op: "account";
      brand: string;
      network: Network;
      name: string;
      language: string;
    }
  | { op: "group"; brand: string; name: string; ids: string[] }
  | { op: "toggle"; id: string }
  | { op: "language"; id: string; language: string }
  | {
      op: "plan";
      video?: { topic: string } | { style: "Color" | "Simple" | "Documentary" };
      campaign?: string;
      attachment?: SocialAsset;
      /** The description of the attached image. */
      alt?: string | null;
      title: string;
      source?: Source;
      variants: Variant[];
      schedule: boolean;
    }
  | {
      op: "batch";
      campaign: string;
      schedule: boolean;
      rows: { title: string; variants: Variant[] }[];
    }
  | { op: "retryFailed"; ids: string[]; at: string; confirmed: true }
  | { op: "approveVideo"; id: string; cut: VideoCut; confirmed: true }
  | { op: "move"; id: string; at: string }
  | { op: "campaign"; ids: string[]; name: string | null }
  | { op: "edit"; id: string; text: string; at: string }
  | { op: "label"; id: string; of: string; on: boolean; reason?: string }
  /** An empty text removes the description. */
  | { op: "describe"; id: string; of: string; text: string | null }
  | { op: "schedule" | "pause" | "cancel"; ids: string[] }
  | { op: "read"; id: string }
  | { op: "reconcile"; id: string; receiptId: string }
  | { op: "resolveReply"; id: string }
  | { op: "record"; id: string; url: string }
  | {
      op: "import";
      account: string;
      url: string;
      title: string;
      text: string;
      at: string;
    }
  | { op: "measure"; id: string; measurement: Omit<Measurement, "capturedAt"> }
  | {
      op: "receive";
      account: string;
      kind: "comment" | "message";
      text: string;
    }
  | { op: "reply"; id: string; reply: string; closed: boolean };

/** What the creator agrees to for the approved Posts of one brand. */
export interface RemindersInput {
  op: "agree";
  confirmed: true;
  brand: string;
  accounts: string[];
  /** A full hour in Malaysia, 8 to 21. */
  hour: number;
  /** For each account, 1 to 7. */
  perWeek: number;
  provider: AiPair;
}
export type RemindersChange =
  | RemindersInput
  | { op: "off"; brand: string }
  | { op: "dismiss"; topic: string };
export interface BrandReminders {
  brand: string;
  /** What has to be done first. Null when nothing stands in the way. */
  missing: "profile" | "draft-only" | null;
  /** The level is on. Work may still be paused with the brand. */
  on: boolean;
  paused: boolean;
  /** The last day of the brand's consent. */
  until?: string;
  accounts: string[];
  hour: number;
  perWeek: number;
  today: number;
}
export interface RemindersView {
  provider: AiPair | null;
  /** The instructions of one request, without the Post. */
  prompt: string;
  perDay: number;
  brands: BrandReminders[];
  /** Posts whose request had no usable answer. */
  failed: { topic: string; title: string; brand: string }[];
}

export interface SocialHealth {
  version: number;
  live: boolean;
  renewal: boolean;
  dispatch: WorkerPulse;
  refresh: WorkerPulse;
  issues: {
    post: string;
    account: string;
    title: string;
    at: string;
    reason: "overdue" | "missed" | "held" | "uncertain" | "stuck" | "disabled";
  }[];
  connections: {
    account: string;
    state: "connected" | "expiring" | "expired" | "missing" | "unavailable";
    expiresAt?: number;
    renewable: boolean;
  }[];
}
export interface WorkerPulse {
  state: "disabled" | "starting" | "healthy" | "stalled" | "failed";
  lastSuccess?: number;
  failures: number;
}

/** The starting copy to write a version of for each account. */
export interface VersionsInput {
  title: string;
  text: string;
  accounts: string[];
}
/** The exact request one confirmation sends, once, until it expires. */
export interface VersionsPreview {
  token: string;
  expiresAt: string;
  model: AiPair;
  prompt: string;
  accounts: { account: string; network: Network; language: string }[];
  /** The profile named like the brand. Absent without one. */
  brand?: BrandProfile;
}
/** One account's version with hints to check. Null when none was usable. */
export interface PostVersion {
  account: string;
  text: string | null;
  /** Numbers and links that the starting copy does not have. */
  numbers: string[];
  links: string[];
  /** Links of the starting copy that the version lost. */
  lost: string[];
  avoided: string[];
}

/** "look" is a hint. Only "fix" keeps Veyra from publishing. "unknown" could not run. */
export type ReadyResult = "fine" | "look" | "fix" | "unknown";
export interface ReadyCheck {
  check:
    | "length"
    | "hashtags"
    | "mentions"
    | "leftovers"
    | "facts"
    | "avoided"
    | "repeats"
    | "source"
    | "label"
    | "description"
    | "captions";
  result: ReadyResult;
  text: string;
}
export interface ReadyMedia {
  of: string;
  kind: "image" | "video";
  /** "made" when Veyra's own records show a synthetic voice or a generated scene. */
  origin: "made" | "unknown";
  label: "on" | "off" | "undecided";
  reason?: string;
  /** Absent without a description, null when none is needed. */
  alt?: string | null;
}
/** One open post as it is saved. */
export interface ReadyPost {
  id: string;
  checks: ReadyCheck[];
  media: ReadyMedia | null;
}
