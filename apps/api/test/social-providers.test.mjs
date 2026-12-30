import assert from "node:assert/strict";
import test from "node:test";
import {
  deliver,
  xConflict,
  xCostMilliUsd,
} from "../dist/modules/social/providers.js";

const page = {
  platform: "facebook",
  nativeId: "123",
  text: "Hello & goodbye",
  token: "synthetic",
};
const reel = {
  ...page,
  platform: "instagram",
  mediaUrl: "https://assets.invalid/test.mp4?sig=fixture",
};
const resume = { ...reel, uploadId: "456", mediaUrl: undefined };
const ok = (body) => ({ status: 200, body });
function fixture(...responses) {
  const calls = [];
  const send = async (request) => {
    calls.push(request);
    const response = responses.shift();
    if (!response || response instanceof Error)
      throw new Error("sensitive provider failure");
    return response;
  };
  return { calls, send };
}

test("Page requests isolate accounts and keep credentials out of URLs and errors", async () => {
  const { calls, send } = fixture(ok({ id: "123_42" }), {
    status: 403,
    body: "secret",
  });
  assert.deepEqual(await deliver(page, send), {
    status: "published",
    nativeId: "123_42",
    url: "https://www.facebook.com/123/posts/42",
  });
  const result = await deliver(
    { ...page, nativeId: "234", token: "second" },
    send,
  );
  assert.equal(result.status, "failed");
  assert.doesNotMatch(JSON.stringify(result), /secret|second/);
  assert.deepEqual(
    calls.map((r) => r.url),
    [
      "https://graph.facebook.com/v27.0/123/feed",
      "https://graph.facebook.com/v27.0/234/feed",
    ],
  );
  assert.deepEqual(
    calls.map((r) => r.headers.Authorization),
    ["Bearer synthetic", "Bearer second"],
  );
  assert.equal(new URLSearchParams(calls[0].body).get("message"), page.text);
});

test("unconfirmed writes are never replayed, definitive throttling retains backoff", async () => {
  for (const response of [
    new Error(),
    { status: 503 },
    ok({}),
    ok({ id: "234_42" }),
  ]) {
    const { send, calls } = fixture(response);
    const result = await deliver(page, send);
    assert.equal(result.status, "uncertain");
    assert.doesNotMatch(JSON.stringify(result), /sensitive/);
    assert.equal(calls.length, 1);
  }
  const retry = await deliver(
    page,
    fixture({ status: 429, retryAfterSeconds: 120 }).send,
  );
  assert.equal(retry.status, "retry");
  assert.equal(retry.retryAfterSeconds, 120);
});

test("Reels checkpoint upload, poll and publish once with a confirmed permalink", async () => {
  const permalink = "https://www.instagram.com/reel/a_b-1/";
  const { send, calls } = fixture(
    ok({ id: "456" }),
    ok({ status_code: "IN_PROGRESS" }),
    ok({ status_code: "FINISHED" }),
    ok({ id: "789" }),
    ok({ permalink }),
  );
  const processing = { status: "processing", uploadId: "456" };
  assert.deepEqual(await deliver(reel, send), processing);
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(calls[0].body)), {
    media_type: "REELS",
    video_url: reel.mediaUrl,
    caption: reel.text,
  });
  assert.deepEqual(await deliver(resume, send), processing);
  assert.deepEqual(await deliver(resume, send), {
    status: "published",
    nativeId: "789",
    url: permalink,
  });
  assert.deepEqual(
    calls.map((r) => r.url),
    [
      "123/media",
      "456?fields=status_code",
      "456?fields=status_code",
      "123/media_publish",
      "789?fields=permalink",
    ].map((s) => "https://graph.instagram.com/v27.0/" + s),
  );
  assert.equal(calls[3].body, "creation_id=456");
});

test("Reels never resubmit published or failed containers and preserve confirmed IDs after link lookup failure", async () => {
  for (const [code, expected] of [
    ["PUBLISHED", "uncertain"],
    ["ERROR", "failed"],
    ["EXPIRED", "failed"],
    ["UNKNOWN", "uncertain"],
  ]) {
    const { send, calls } = fixture(ok({ status_code: code }));
    assert.equal((await deliver(resume, send)).status, expected);
    assert.deepEqual(
      calls.map((r) => r.method),
      ["GET"],
    );
  }
  assert.equal(
    (await deliver(resume, fixture(new Error()).send)).status,
    "retry",
  );
  const { send } = fixture(
    ok({ status_code: "FINISHED" }),
    ok({ id: "789" }),
    new Error(),
  );
  assert.deepEqual(await deliver(resume, send), {
    status: "published",
    nativeId: "789",
  });
});

test("X gates links and similar cross-account copy before sending", async () => {
  assert.equal(xCostMilliUsd("Hi"), 15);
  for (const url of ["https://example.invalid", "example.org", "例子。测试"])
    assert.equal(xCostMilliUsd(url), 200);
  assert.equal(
    xConflict("An example of a repeated message!", [
      "AN example of a repeated message #new",
    ]),
    true,
  );
  const x = { ...page, platform: "x", text: "Review example.org" };
  const { send, calls } = fixture(ok({ data: { id: "42" } }));
  for (const limits of [
    undefined,
    { remainingMilliUsd: 199, otherTexts: [] },
    { remainingMilliUsd: 200, otherTexts: ["REVIEW example.org!"] },
  ]) {
    assert.equal((await deliver({ ...x, x: limits }, send)).status, "failed");
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(
    await deliver(
      { ...x, x: { remainingMilliUsd: 200, otherTexts: ["Different"] } },
      send,
    ),
    { status: "published", nativeId: "42", url: "https://x.com/i/status/42" },
  );
  assert.equal(calls[0].url, "https://api.x.com/2/tweets");
  assert.deepEqual(JSON.parse(calls[0].body), { text: x.text });
});

test("manual TikTok and invalid destinations never invoke transport", async () => {
  const { send, calls } = fixture();
  assert.equal(
    (await deliver({ ...page, platform: "tiktok", token: undefined }, send))
      .status,
    "manual",
  );
  for (const invalid of [
    { ...page, nativeId: "me" },
    { ...page, token: "" },
    { ...reel, mediaUrl: "file:///media" },
    { ...resume, uploadId: "../me" },
  ]) {
    assert.equal((await deliver(invalid, send)).status, "failed");
  }
  assert.equal(calls.length, 0);
});
