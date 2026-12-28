import assert from "node:assert/strict";
import { test } from "node:test";
import { studioSpokenLine } from "../dist/modules/topics/studio-spoken.js";

const cases = [
  ["VLLM, in capitals, is not vLLM.", "V L L M, in capitals, is not V L L M."],
  ["Use vLLM's server or a vLLM-based one.", "Use V L L M's server or a V L L M-based one."],
  ["More RAM, not a ROM or two SIMs.", "More ram, not a rom or two sims."],
  ["RAM's job, an eSIM, a PIN, a LAN-only WAN.", "ram's job, an e sim, a pin, a lan-only wan."],
  ["It costs $20.", "It costs 20 dollars."],
  ["Pay $1, then $1,500, not $1.", "Pay 1 dollar, then 1,500 dollars, not 1 dollar."],
  ["A $20 plan and an $8 cable.", "A 20 dollar plan and an 8 dollar cable."],
  ["It is $3.99 or $1.01.", "It is 3 dollars and 99 cents or 1 dollar and 1 cent."],
  ["Save $0.50 or $5.00.", "Save 50 cents or 5 dollars."],
  ["Each call is $0.002.", "Each call is 0.002 dollars."],
  ["It raised $20 million and $1.5 billion.", "It raised 20 million dollars and 1.5 billion dollars."],
  ["It raised a $20 million round.", "It raised a 20 million dollar round."],
];

for (const [line, spoken] of cases) {
  test(`speaks "${line}"`, () => assert.equal(studioSpokenLine(line), spoken));
}

test("a clear take pauses before each joining and, and nowhere else", () => {
  assert.equal(studioSpokenLine("It passes the image and question to VLLM and vLLM.", true), "It passes the image, and question to V L L M, and V L L M.");
  for (const line of ["Salt, and pepper.", "And then it ends.", "The band and", "An android sand."]) assert.equal(studioSpokenLine(line, true), line);
});

test("a pause can be placed before one misheard word", () => {
  const line = "The PC puts the photo on the drive in swap, and that is slower than RAM.";
  assert.equal(studioSpokenLine(line, 8), "The PC puts the photo on the drive, in swap, and that is slower than ram.");
  // Nothing to add at the start, after a pause, past the end or for a position that is not one.
  for (const at of [0, 10, 99, -1, 1.5]) assert.equal(studioSpokenLine(line, at), studioSpokenLine(line), String(at));
  // A pause never changes which words are said.
  assert.equal(studioSpokenLine("It raised $20 million today.", 2), "It raised, 20 million dollars today.");
  assert.equal(studioSpokenLine("It raised $20 million today.", 3), "It raised 20 million dollars today.");
  assert.equal(studioSpokenLine("Take a $20 plan.", 2), "Take a 20 dollar plan.");
});

test("leaves everything else exactly as written", () => {
  for (const line of ["LLM and VLM, 75% of 1,000 files.", "MyVLLMs and vllm stay.", "DRAM, PROGRAM, LANE, SIMPLE and PINs2 stay.", "Run $HOME or pay US$20, $20k or $1,50.",
    "It raised $1.5M, then $2.5k and $1.25B.", "It costs $20-30 or $1–2 million.", "It raised $1 millions.", "  Two  spaces.\n"]) {
    assert.equal(studioSpokenLine(line), line);
  }
});
