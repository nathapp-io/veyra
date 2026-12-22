import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { exerciseHttp } from "./research-cases.mjs";

test("Research HTTP validation, isolation and error mapping", () =>
  exerciseHttp(null, async ({ request, calls, input, path, store }) => {
    calls.length = 0;
    await request("GET", "research", undefined, 400, "bad");
    await request("PATCH", "claims/bad", { status: "open" }, 400);
    for (const body of [
      { status: "pending" },
      { status: "verified", text: "x" },
      {},
    ])
      await request("PATCH", path, body, 400);
    for (const body of [
      { ...input, status: "verified" },
      { ...input, sourceId: "bad" },
      { text: 1 },
      [],
      {},
    ])
      await request("POST", "claims", body, 400);
    for (const body of [
      { kind: "book", value: "a" },
      { kind: "citation", value: 5 },
      { kind: "citation", value: "ok", id: "x" },
    ])
      await request("POST", "sources", body, 400);
    for (const value of [
      "javascript:alert(1)",
      "https:///x",
      "https://x y",
      "https://user:pass@example.org",
      "example.org",
      "https://[",
    ])
      await request("POST", "sources", { kind: "url", value }, 400);
    for (const value of [" ", "x\0", "x\ud800"]) {
      for (const kind of ["url", "citation"])
        await request("POST", "sources", { kind, value }, 400);
      await request("POST", "claims", { ...input, text: value }, 400);
    }
    assert.equal(calls.length, 0);
    const text = "😀".repeat(1000);
    const url = "https://example.org/" + "a".repeat(2028);
    for (const [route, body, key] of [
      ["sources", { kind: "url", value: url }, "value"],
      ["sources", { kind: "citation", value: text }, "value"],
      ["claims", { ...input, text }, "text"],
    ]) {
      await request("POST", route, body);
      calls.length = 0;
      await request("POST", route, { ...body, [key]: body[key] + " " }, 400);
      assert.equal(calls.length, 0);
    }
    for (const [key, method, route, body] of [
      ["research", "GET", "research"],
      ["addSource", "POST", "sources", { kind: "citation", value: "a" }],
      ["addClaim", "POST", "claims", input],
      ["setClaimStatus", "PATCH", path, { status: "verified" }],
    ]) {
      await request(method, route, body, 404, randomUUID());
      store[key] = async () => {
        throw Error("synthetic-secret");
      };
      await request(method, route, body, 503);
    }
  }));
