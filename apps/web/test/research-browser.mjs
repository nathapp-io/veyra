import { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { startSuggestionSpy } from "./suggestion-spy-bundle.mjs";

const webRoot = fileURLToPath(new URL("../", import.meta.url));
const nextBin = fileURLToPath(
  new URL("../../../node_modules/next/dist/bin/next", import.meta.url),
);

let baseUrl = "";
let server;
let browser;

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function launchBrowser() {
  try {
    return await chromium.launch();
  } catch (error) {
    if (!String(error?.message ?? "").includes("Executable doesn't exist")) {
      throw error;
    }
    // A checkout that has not downloaded the pinned Chromium revision yet can
    // still run these scenarios against an installed Chrome channel.
    return await chromium.launch({ channel: "chrome" });
  }
}

before(async () => {
  const port = await freePort();
  server = spawn(
    process.execPath,
    [nextBin, "start", "--hostname", "127.0.0.1", "--port", String(port)],
    { cwd: webRoot, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  server.stdout.setEncoding("utf8").on("data", (chunk) => (output += chunk));
  server.stderr.setEncoding("utf8").on("data", (chunk) => (output += chunk));
  baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30000;
  for (;;) {
    if (server.exitCode !== null) {
      throw new Error(`The built studio failed to start.\n${output}`);
    }
    try {
      const res = await fetch(baseUrl);
      if (res.ok) break;
    } catch {
      // The server is not listening yet.
    }
    if (Date.now() > deadline) {
      throw new Error(`The built studio did not answer in time.\n${output}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  server?.kill();
});

/** One page of the studio at `url` with the topic API intercepted. */
async function studioAt(t, url, width, init) {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  t.after(() => page.close());
  page.setDefaultTimeout(4500);
  if (init) await page.addInitScript(init);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const state = { sources: [], claims: [] };
  const writes = [];
  const topics = ["Alpha", "Beta"].map((title, i) => ({
    title,
    id: String(i + 1),
    format: "Post",
  }));
  const control = {};
  const requests = [];
  await page.route("**/api/topic-progress", route=>route.fulfill({json:{ret:0,data:[]}}));
  await page.route("**/api/topics**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    requests.push(url.pathname);
    const [, , , id, resource, claimId] = url.pathname.split("/");
    const send = (data) => route.fulfill({ json: { ret: 0, data } });
    if (!id) return send(topics);
    if (request.method() === "GET") {
      if (control.failRead) {
        control.failRead = false;
        return route.fulfill({ status: 503 });
      }
      if (control.waitRead && id === "1") await control.waitRead;
      return send(id === "1" ? state : { sources: [], claims: [] });
    }
    const input = request.postDataJSON();
    writes.push([request.method(), url.pathname, input]);
    if (control.reject) return route.fulfill({ status: 503 });
    let row;
    if (resource === "sources") {
      row = { ...input, id: "s" + state.sources.length };
      state.sources.push(row);
    } else if (!claimId) {
      row = { ...input, id: "c" + state.claims.length, status: "open" };
      state.claims.push(row);
    } else {
      row = state.claims.find((c) => c.id === claimId);
      row.status = input.status;
    }
    if (control.waitWrite) await control.waitWrite;
    if (control.lost) return route.abort();
    return send(row);
  });
  await page.goto(url);
  async function open(name = "Alpha") {
    await page
      .getByRole("button", { name: new RegExp("^Open " + name) })
      .first()
      .click();
    await button("Research").click();
  }
  return { page, open, button, state, writes, control, requests };
}

export function studio(t, width = 360) {
  return studioAt(t, baseUrl, width);
}

/**
 * The real Studio rendered from a test-only bundle whose SuggestionPanel
 * import is replaced by the spy, so the suite can read the props it mounts.
 */
export async function spyStudio(t, width = 360) {
  const url = await startSuggestionSpy(t);
  return studioAt(t, url, width, () => {
    window.__suggestionSpy = { mounts: [], opened: [] };
  });
}
