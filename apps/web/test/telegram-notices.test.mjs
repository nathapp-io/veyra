// SPEC-032 on the Review page. Every API request is intercepted. Synthetic data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { httpError, ok, studio, studioBase } from "./outputs-browser.mjs";

const example = "Veyra is waiting for you\n1 example to check";
function api(first = "off") {
  const state = { now: { state: first, problem: null, example }, calls: [], fail: null, test: { sent: true, problem: null } };
  state.intercept = async ({ route, request, url }) => {
    if (!url.pathname.startsWith("/api/notices")) return false;
    const method = request.method(), body = request.postData() ? JSON.parse(request.postData()) : null, reply = async (r) => { await route.fulfill(r); return true; };
    if (method !== "GET") state.calls.push([method, url.pathname, body]);
    if (state.fail && (method !== "GET" || state.fail === "read")) { const status = state.fail === "read" ? 503 : state.fail; if (status !== 503 || method !== "GET") state.fail = null; return reply(httpError(status)); }
    if (method === "PUT") state.now = { ...state.now, state: body.on ? "on" : "off", problem: null };
    if (method === "POST") { state.now = { ...state.now, problem: state.test.problem }; return reply(ok({ ...state.test, notices: state.now })); }
    return reply(ok(state.now));
  };
  return state;
}
async function open(t, state, options = {}) {
  const { page } = await studio(t, { intercept: state.intercept, ...options });
  await page.goto(studioBase() + "/review"); const line = page.getByRole("region", { name: "Telegram", exact: true }); await line.waitFor();
  return { page, line, press: (name) => line.getByRole("button", { name, exact: true }).click(), says: (text) => line.getByText(text, { exact: false }).first().waitFor() };
}
const focused = (page, text) => page.waitForFunction((want) => document.activeElement?.textContent?.startsWith(want), text);

test("R1 without settings the page explains the setup and asks for no secret", async (t) => {
  const { line, says } = await open(t, api("unset"));
  await says("not set up"); await line.getByText("How to set it up").click(); await says("@BotFather"); await says("VEYRA_TELEGRAM_CHAT_ID"); await says("never entered on this page");
  assert.equal(await line.locator("input, textarea, button").count(), 0);
});
test("R2 turning on shows what is sent first, and turning off is one click", async (t) => {
  const state = api(), { page, line, press, says } = await open(t, state);
  await press("Turn on…"); await focused(page, "What Veyra sends"); await says("Never a title"); await says("api.telegram.org"); assert.equal(await line.locator("pre").textContent(), example); assert.deepEqual(state.calls, []);
  await press("Cancel"); await focused(page, "Telegram"); await press("Turn on…");
  state.fail = 503; await press("Turn on"); await says("were not turned on"); await focused(page, "Turn on"); await press("Turn on"); await says("What already waits is not sent"); await focused(page, "Telegram on");
  assert.deepEqual(state.calls.map(([, , body]) => body), [{ on: true, confirmed: true }, { on: true, confirmed: true }]);
  await press("Turn off"); await says("Telegram messages are off."); assert.deepEqual(state.calls.at(-1), ["PUT", "/api/notices", { on: false }]);
});
test("R2 and R6 a test says what became of it, and a problem stays visible", async (t) => {
  const state = api(), { page, press, says, line } = await open(t, state);
  await press("Send a test message"); await says("Telegram took the test message."); await focused(page, "Send a test message"); state.fail = 429; await press("Send a test message"); await says("Wait ten seconds");
  state.now = { ...state.now, state: "on" }; state.test = { sent: false, problem: "refused" }; await press("Send a test message"); await says("Telegram refused the message");
  assert.ok(await line.locator("p.alert").count()); state.test = { sent: true, problem: null }; await press("Send a test message"); await line.locator("p.alert").waitFor({ state: "detached" });
});
test("R2 an unreadable state is never shown as off", async (t) => {
  const state = api("on"); state.fail = "read"; const { page, press, says, line } = await open(t, state);
  await says("could not be checked"); assert.equal(await line.getByRole("button", { name: "Turn on…" }).count(), 0); state.fail = null; await press("Check again"); await says("Veyra writes when"); await focused(page, "Telegram on");
});
for (const width of [320, 390, 1000, 1440])
  test(`the terms and the setup fit at ${width} px`, async (t) => {
    for (const first of ["off", "unset"]) {
      const { page, line, press } = await open(t, api(first), { width });
      if (first === "off") await press("Turn on…"); else await line.getByText("How to set it up").click();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.equal(await line.locator("button, summary").evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().height < 44).length), 0);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/telegram-${first}-${width}.png`, fullPage: true });
    }
  });
