/**
 * Narration auditions and choices in the memory store. The shared cases are the
 * same ones the PostgreSQL suite runs; the cases below add the decoder parity
 * check and the memory-specific lifecycle.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  decodeNarrationBoard,
  narrationLinesFrom,
} from "../dist/modules/topics/narration-view.js";
import {
  BEATS,
  boardFixtures,
  narrationSeed,
  queueRequest,
  sharedNarrationCases,
} from "./narration-store-cases.mjs";
import { createClock } from "./render-store-cases.mjs";
import { openStorage } from "./storage-context.mjs";

const studio = await import("../../web/app/storyboard.ts");

const memoryStore = async (t) => {
  const clock = createClock();
  const store = await openStorage(null, { defer: (fn) => t.after(fn) }, { now: clock.now });
  return { store, clock };
};

for (const [acceptance, name, scenario] of sharedNarrationCases) {
  test(`${acceptance} ${name} in the memory store`, async (t) => {
    const { store, clock } = await memoryStore(t);
    await scenario(store, clock);
  });
}

test("the API decoder agrees with the studio decoder on every parity fixture", () => {
  for (const fixture of boardFixtures()) {
    const decoded = studio.decodeStoryboard(fixture.text);
    assert.equal(
      decoded.kind === "storyboard",
      fixture.accepted,
      `${fixture.name}: the studio decoder's verdict`,
    );
    assert.equal(
      decodeNarrationBoard(fixture.text) !== null,
      fixture.accepted,
      `${fixture.name}: the API decoder's verdict`,
    );
    if (!fixture.accepted) continue;
    // Both read the same beat lines, whitespace included.
    assert.deepEqual(
      narrationLinesFrom(fixture.text),
      Object.fromEntries(
        decoded.storyboard.scenes.map((scene, index) => [BEATS[index], scene.line]),
      ),
      `${fixture.name}: the beat lines both decoders read`,
    );
  }
});

test("a new memory store forgets narration takes and choices", async (t) => {
  const first = (await memoryStore(t)).store;
  const fixture = await narrationSeed(first, { title: "Forgotten narration" });
  const request = queueRequest(fixture, "Hook");
  const view = await first.queueTake(fixture.subject.id, fixture.revisionId, request);
  assert.equal(view.takes[0].state, "queued");
  // A second store knows the topic only once it is inserted again, and stores
  // no revision or take of the first store's state.
  const second = (await memoryStore(t)).store;
  assert.equal(await second.readNarration(fixture.subject.id, fixture.revisionId), null);
  await second.insert(fixture.subject);
  assert.equal(await second.readNarration(fixture.subject.id, fixture.revisionId), null);
});
