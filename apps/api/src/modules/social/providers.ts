// Server only. The caller verifies authorization, identity and asset ownership,
// reserves X spend atomically, and checkpoints each result before the next call.
export interface ProviderInput {
  platform: "facebook" | "instagram" | "x" | "tiktok";
  nativeId: string;
  text: string;
  token?: string;
  mediaUrl?: string;
  uploadId?: string;
  /** Tells the network that the media was made with AI. */
  aiLabel?: boolean;
  graphVersion?: string;
  x?: { remainingMilliUsd: number; otherTexts: string[] };
}

interface ProviderResponse {
  status: number;
  body: unknown;
  retryAfterSeconds?: number;
}

// Implementations must enforce timeouts, reject redirects and never replay POSTs.
export type ProviderTransport = (request: {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
  body?: string;
}) => Promise<ProviderResponse>;

export type ProviderResult =
  | { status: "published"; nativeId: string; url?: string }
  | { status: "processing"; uploadId: string }
  | { status: "manual" }
  | {
      status: "failed" | "uncertain" | "retry";
      reason: string;
      retryAfterSeconds?: number;
    };

// https://docs.x.com/x-api/getting-started/pricing. Include bare and IDN domains.
export function xCostMilliUsd(text: string): number {
  return /https?:|[\p{L}\p{N}][.。．｡][\p{L}\p{N}]/iu.test(
    text.normalize("NFKC"),
  )
    ? 200
    : 15;
}

function comparable(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/https?:\/\/\S+|www\.\S+/gu, "")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

function trigrams(value: string) {
  const chars = Array.from(value);
  return new Set(chars.slice(2).map((_, i) => chars.slice(i, i + 3).join("")));
}

// Conservative review gate for repeated copy, small edits and appended tags.
export function xConflict(text: string, others: string[]): boolean {
  const candidate = comparable(text);
  const grams = trigrams(candidate);
  return others.some((other) => {
    const prior = comparable(other);
    if (candidate === prior) return true;
    const previous = trigrams(prior);
    const shorter = Math.min(grams.size, previous.size);
    if (!shorter) return false;
    let shared = 0;
    for (const gram of previous) if (grams.has(gram)) shared++;
    return shared >= 0.8 * shorter;
  });
}

function field(body: unknown, key: string): unknown {
  return body && typeof body === "object"
    ? (body as Record<string, unknown>)[key]
    : undefined;
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,32}$/.test(value);
}

function failed(reason: string): ProviderResult {
  return { status: "failed", reason };
}

const uncertain: ProviderResult = {
  status: "uncertain",
  reason: "Reconcile provider outcome before retrying.",
};

function problem(
  response: ProviderResponse,
  read = false,
): ProviderResult | undefined {
  const { status, retryAfterSeconds } = response;
  if (status >= 200 && status < 300) return;
  if (status === 429 || (read && (status === 408 || status >= 500))) {
    return {
      status: "retry",
      reason: "Provider temporarily unavailable.",
      ...(Number.isSafeInteger(retryAfterSeconds) &&
      Number(retryAfterSeconds) > 0
        ? { retryAfterSeconds }
        : {}),
    };
  }
  if (status === 401 || status === 403)
    return failed("Reconnect account or check permissions.");
  if (status >= 400 && status < 500 && status !== 408 && status !== 409)
    return failed("Provider rejected request.");
  return uncertain;
}

export async function deliver(
  input: ProviderInput,
  transport: ProviderTransport,
): Promise<ProviderResult> {
  const {
    nativeId,
    text,
    platform,
    token,
    uploadId,
    mediaUrl,
    graphVersion = "v27.0",
  } = input;
  if (platform === "tiktok") return { status: "manual" };
  if (!identifier(nativeId) || !token || /\s/.test(token))
    return failed("Invalid account or credential.");
  if (platform !== "instagram" && (!text.trim() || mediaUrl || uploadId))
    return failed("Text only.");
  // Only the Reel request below has a place for it.
  if (platform !== "instagram" && input.aiLabel)
    return failed("This network cannot receive the AI label.");
  const headers = { Authorization: `Bearer ${token}` };
  const get = (url: string) => transport({ method: "GET", url, headers });
  const post = (url: string, values: Record<string, string>) =>
    transport({
      method: "POST",
      url,
      headers: {
        ...headers,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(values).toString(),
    });

  try {
    if (platform === "x") {
      if (
        !input.x ||
        !Number.isSafeInteger(input.x.remainingMilliUsd) ||
        input.x.remainingMilliUsd < xCostMilliUsd(text)
      )
        return failed("X monthly budget exceeded.");
      if (xConflict(text, input.x.otherTexts))
        return failed("Review duplicate or similar X copy.");
      const response = await transport({
        method: "POST",
        url: "https://api.x.com/2/tweets",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const error = problem(response);
      if (error) return error;
      const id = field(field(response.body, "data"), "id");
      return identifier(id)
        ? {
            status: "published",
            nativeId: id,
            url: `https://x.com/i/status/${id}`,
          }
        : uncertain;
    }

    if (!/^v\d+\.\d+$/.test(graphVersion))
      return failed("Invalid Graph version.");
    if (platform === "facebook") {
      const response = await post(
        `https://graph.facebook.com/${graphVersion}/${nativeId}/feed`,
        { message: text },
      );
      const error = problem(response);
      if (error) return error;
      const id = field(response.body, "id");
      if (typeof id !== "string" || !id.startsWith(`${nativeId}_`))
        return uncertain;
      const postId = id.slice(nativeId.length + 1);
      if (!identifier(postId)) return uncertain;
      return {
        status: "published",
        nativeId: id,
        url: `https://www.facebook.com/${nativeId}/posts/${postId}`,
      };
    }

    if (platform !== "instagram") return failed("Unsupported account.");
    const base = `https://graph.instagram.com/${graphVersion}`;
    if (uploadId === undefined) {
      if (!mediaUrl || !URL.canParse(mediaUrl))
        return failed("Missing Reel URL.");
      const asset = new URL(mediaUrl);
      if (asset.protocol !== "https:" || asset.username || asset.password)
        return failed("Invalid Reel URL.");
      const response = await post(`${base}/${nativeId}/media`, {
        media_type: "REELS",
        video_url: mediaUrl,
        caption: text,
        ...(input.aiLabel ? { is_ai_generated: "true" } : {}),
      });
      const error = problem(response);
      if (error) return error;
      const id = field(response.body, "id");
      return identifier(id)
        ? { status: "processing", uploadId: id }
        : uncertain;
    }

    if (!identifier(uploadId)) return failed("Invalid Reel container.");
    const poll = await get(`${base}/${uploadId}?fields=status_code`).catch(
      () => undefined,
    );
    if (!poll)
      return { status: "retry", reason: "Container check interrupted." };
    const pollError = problem(poll, true);
    if (pollError) return pollError;
    switch (field(poll.body, "status_code")) {
      case "IN_PROGRESS":
        return { status: "processing", uploadId };
      case "ERROR":
      case "EXPIRED":
        return failed("Reel processing failed or expired.");
      case "FINISHED":
        break;
      default:
        return uncertain; // Includes PUBLISHED without a known media ID.
    }
    const response = await post(`${base}/${nativeId}/media_publish`, {
      creation_id: uploadId,
    });
    const error = problem(response);
    if (error) return error;
    const id = field(response.body, "id");
    if (!identifier(id)) return uncertain;
    const published: ProviderResult = { status: "published", nativeId: id };
    // A permalink lookup failure must never invalidate a confirmed publication.
    try {
      const lookup = await get(`${base}/${id}?fields=permalink`);
      const link = field(lookup.body, "permalink");
      if (
        lookup.status === 200 &&
        typeof link === "string" &&
        /^https:\/\/(?:www\.)?instagram\.com\/(?:reel|p)\/[\w-]+\/?$/.test(link)
      )
        published.url = link;
    } catch {
      /* Reconcile missing permalink separately. */
    }
    return published;
  } catch {
    // A write may have succeeded. Never leak a transport exception or retry blindly.
    return uncertain;
  }
}
