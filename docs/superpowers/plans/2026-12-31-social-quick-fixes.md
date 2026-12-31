# Social Studio Quick Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Social Studio readable on a first visit and on a phone, without changing what it can do.

**Architecture:** One new pure module, `dates.ts`, owns date wording. Everything else is a local edit to existing Social components. State stays where it is, in `page.tsx`.

**Tech Stack:** Next.js 16, React 19, TypeScript, `node:test` with Playwright against the built app.

**Spec:** [SPEC-023](../../specs/SPEC-023-social-quick-fixes.md)

## Global Constraints

- Changes stay in `apps/web` and `docs`. No API, contract, database or dependency change.
- Paths below starting with `social/` mean `apps/web/app/social/`. Do not touch `social/demo/`.
- Times are Malaysia time (UTC+8) and must not depend on the browser time zone or on `Intl` output.
- Input values and field labels, `confirm()` text, downloaded files and model prompts keep their current date format.
- Internal names, types and data fields keep the word `rendition`.
- At 390 px the page must not scroll sideways.
- Existing tests keep their assertions. Only the selectors named in Task 2 change.
- Browser tests use the built app. Run `bun run build` from the repository root before every browser test run, including the failing one.
- Synthetic data only. No provider, model or network call.

## Review Focus

- A post recorded late on 31 December UTC, which is already 1 January in Malaysia: day and year follow Malaysia (Task 1).
- A status filter that hides a posted destination: the visible one must not claim "Not posted yet" (Task 2).
- An active chip whose count falls to zero: it stays visible so the filter can be cleared (Task 3).
- An account filter with no recorded post while other accounts have some: the message must not claim nothing was ever posted (Task 4).
- A brand filter that matches no account while the studio has accounts: guided setup must not treat it as a first visit (Task 5).

## Files

| File | Change |
|---|---|
| `social/dates.ts` | New. Date wording |
| `social/page.tsx` | Badge, footer, chips, props for Reports |
| `social/queue.tsx` | Dates, posted status, version wording |
| `social/video.tsx` | Dates, version wording |
| `social/reports.tsx`, `social/campaign-tools.tsx` | Dates, empty state |
| `social/accounts.tsx` | First visit setup |
| `social/composer.tsx` | Quick tags removed |
| `social/workspace.css` | Badge, chips, footer |
| `social/workspace.tsx`, `weekly.tsx`, `planner.tsx`, `ideas.tsx`, `experiments.tsx`, `health.tsx`, `delivery-editor.tsx` | Dates only |
| `apps/web/test/social-dates.test.mjs` | New. Unit tests |
| `apps/web/test/social-quick-fixes.test.mjs` | New. Browser tests |

---

### Task 1: Plain dates

**Files:**
- Create: `social/dates.ts`, `apps/web/test/social-dates.test.mjs`, `apps/web/test/social-quick-fixes.test.mjs`
- Modify: the display sites listed in Step 3, `social/workspace.css`

**Interfaces:**
- Produces, in `social/dates.ts` (no imports, so Node can load it directly):
  - `when(at: string | number, now?: number): string`
  - `dayLabel(at: string | number, now?: number): string`
  - `clock(at: string | number): string`
  - `dateRange(from: string, to: string, now?: number): string`, both `YYYY-MM-DD`
  - `weekRange(week: string, now?: number): string`, `week` is the Monday as `YYYY-MM-DD`
  - `now` defaults to `Date.now()`
- Produces, in `social-quick-fixes.test.mjs`: `board(changes)`, `delivery(changes)` and `open(t, data, path)`. Later tasks add cases to this file.

- [ ] **Step 1: Write the failing unit test** in `social-dates.test.mjs`

```js
import test from "node:test";
import assert from "node:assert/strict";
import { clock, dateRange, dayLabel, weekRange, when } from "../app/social/dates.ts";

const now = Date.parse("2026-12-31T04:00:00Z");

test("times read in Malaysia time with the year only when it differs", () => {
  assert.equal(when("2026-12-31T04:45:00.000Z", now), "Thu 31 Dec, 12:45 pm");
  assert.equal(when(Date.parse("2026-12-31T04:45:00Z"), now), "Thu 31 Dec, 12:45 pm");
  assert.equal(when("2025-04-02T01:00:00.000Z", now), "Wed 2 Apr 2025, 9:00 am");
  assert.equal(dayLabel("2026-12-31T04:45:00.000Z", now), "Thu 31 Dec");
});
test("the Malaysian day decides the date and the current year", () => {
  assert.equal(when("2026-12-31T17:30:00.000Z", now), "Fri 1 Jan 2027, 1:30 am");
  const newYear = Date.parse("2026-12-31T16:30:00Z");
  assert.equal(dayLabel("2026-12-31T17:30:00.000Z", newYear), "Fri 1 Jan");
});
test("midnight and noon", () => {
  assert.equal(clock("2026-12-30T16:00:00.000Z"), "12:00 am");
  assert.equal(clock("2026-12-31T04:00:00.000Z"), "12:00 pm");
});
test("ranges are judged by their first day", () => {
  assert.equal(weekRange("2026-12-28", now), "28 Dec to 3 Jan");
  assert.equal(weekRange("2024-12-30", now), "30 Dec 2024 to 5 Jan 2025");
  assert.equal(dateRange("2026-11-30", "2026-12-27", now), "30 Nov to 27 Dec");
});
```

Run: `node --test apps/web/test/social-dates.test.mjs`
Expected: FAIL, `dates.ts` cannot be found.

- [ ] **Step 2: Implement `social/dates.ts`** with fixed English day and month name arrays and UTC getters on the time shifted by 8 hours. Run the same command. Expected: 4 tests pass.

- [ ] **Step 3: Write the failing browser test.** Create `social-quick-fixes.test.mjs`:

```js
// After bun run build. Synthetic boards only, no API or external network.
import test from "node:test";
import assert from "node:assert/strict";
import { studio, studioBase } from "./brief-browser.mjs";

const account = (id, brand = "Example") => ({
  id, brand, name: id, network: "instagram", language: "English", paused: false,
});
const board = (changes = {}) => ({
  version: 1, brands: ["Example"], accounts: [account("one"), account("two")],
  posts: [], inbox: [], stale: [], durable: false, live: false, ...changes,
});
const delivery = (changes = {}) => ({
  id: "p1", plan: "plan", account: "one", title: "Mint", text: "Grow mint",
  at: "2025-04-02T01:00:00.000Z", state: "draft", metrics: [], history: [],
  ...changes,
});
async function open(t, data, path = "/social") {
  const { page } = await studio(t, { width: 390, height: 844 });
  await page.route("**/api/social**", (route) =>
    route.request().url().endsWith("/social/health")
      ? route.fulfill({ status: 503, json: { ret: 1 } })
      : route.fulfill({ json: { ret: 0, data } }),
  );
  await page.goto(studioBase() + path);
  await page.getByRole("heading", { name: "Social studio" }).waitFor();
  return page;
}

test("dates are plain and the time zone is stated once", async (t) => {
  const page = await open(t, board({ posts: [delivery()] }), "/social?section=Posts");
  await page.getByText("Wed 2 Apr 2025, 9:00 am", { exact: true }).waitFor();
  assert.equal(
    await page.getByText("All times are Malaysia time (MYT, UTC+8).").count(), 1);
  assert.equal(await page.getByText("MYT · UTC+8").count(), 0);
  await page.getByRole("button", { name: "Calendar", exact: true }).click();
  await page.getByRole("heading", { name: "Wed 2 Apr 2025", exact: true }).waitFor();
  assert.equal(await page.getByText(/Week of/).count(), 0);
});
```

Run: `bun run build && node --test apps/web/test/social-quick-fixes.test.mjs`
Expected: FAIL waiting for "Wed 2 Apr 2025, 9:00 am".

- [ ] **Step 4: Use the helpers at these display sites**, dropping the adjacent `MYT`:

| File | Site | Helper |
|---|---|---|
| `page.tsx` | Remove `<span>MYT · UTC+8</span>`. Add `<footer className="time-note">All times are Malaysia time (MYT, UTC+8).</footer>` as the last child of `.studio-work`, on every tab | none |
| `queue.tsx` | Post time, Latest, History | `when` |
| `queue.tsx` | `h2.day` text. Keep `date` for the comparison | `dayLabel` |
| `workspace.tsx` | Next on the calendar | `when` |
| `workspace.tsx` | `Week of {week}` heading | `weekRange` |
| `workspace.tsx` | Time inside a calendar day's post button | `clock` |
| `reports.tsx` | Row time, Saved permanently, Window ends | `when` |
| `reports.tsx` | Week option text `From {w} · MYT`. Keep `value={w}` | `weekRange` |
| `campaign-tools.tsx` | `coverage().next`, and the variant summary | `when` |
| `weekly.tsx` | Check back after | `when` |
| `weekly.tsx` | `published {from} through {to}` becomes `published {dateRange(from, to)}` | `dateRange` |
| `planner.tsx` | `Week of {limits.week}` heading | `weekRange` |
| `planner.tsx` | Proposed and Existing row time. Leave `describe()` alone, it is the download text | `when` |
| `ideas.tsx` | Both times | `when` |
| `experiments.tsx` | Replace the local `stamp` with `when` | `when` |
| `health.tsx` | The local `time` helper and the incident time | `when` |
| `delivery-editor.tsx` | Imported receipt options, saved version time | `when` |
| `video.tsx` | Time in `VideoResults` | `when` |

Style `.time-note` in `workspace.css` with `color: var(--soft)`, 13 px text and 24 px top margin.

- [ ] **Step 5: Verify**

Run: `bun run build && node --test apps/web/test/social-dates.test.mjs apps/web/test/social-quick-fixes.test.mjs apps/web/test/social-browser.test.mjs`
Expected: all pass.
Run: `grep -rn 'replace("T", " ")' apps/web/app/social --include='*.tsx' --exclude-dir=demo`
Expected: only the `confirm()` text in `queue.tsx` and `describe()` in `planner.tsx`.

- [ ] **Step 6: Commit** `feat(social): show plain Malaysian dates`

---

### Task 2: Plain words

**Files:**
- Modify: `social/page.tsx` (`.studio-top`), `social/queue.tsx`, `social/video.tsx`, `social/workspace.css`, `docs/social-video.md`, `apps/web/test/social-video-smoke.mjs`
- Test: `apps/web/test/social-quick-fixes.test.mjs`

**Interfaces:**
- Consumes: the test helpers from Task 1.
- Produces: `postedStatus(posts: Delivery[], plan: string): string | undefined`, private to `queue.tsx`. It ignores cancelled deliveries and returns `undefined` when fewer than two remain.

- [ ] **Step 1: Write the failing tests**

```js
test("the demo badge explains itself and live stays visible", async (t) => {
  const page = await open(t, board());
  const note = page.getByText(/cleared when the API restarts/);
  assert.equal(await note.isVisible(), false);
  await page.locator(".demo-note summary").click();
  assert.equal(await note.isVisible(), true);
  assert.equal(await page.getByText("Live controls enabled").count(), 0);
  const live = await open(t, board({ durable: true, live: true }));
  await live.getByText("Live controls enabled", { exact: true }).waitFor();
  assert.equal(await live.locator(".demo-note").count(), 0);
});
test("posted status counts destinations hidden by a filter", async (t) => {
  const posts = [
    delivery(),
    delivery({ id: "p2", account: "two", state: "recorded" }),
    delivery({ id: "p3", account: "two", state: "cancelled" }),
  ];
  const page = await open(t, board({ posts }), "/social?section=Posts&status=draft");
  await page.getByText("1 of 2 posted", { exact: true }).waitFor();
  assert.equal(await page.getByText("Not posted yet").count(), 0);
});
for (const [state, text] of [["draft", "Not posted yet"], ["recorded", "Posted to all 2"]])
  test("posted status reads " + text, async (t) => {
    const posts = [delivery({ state }), delivery({ id: "p2", account: "two", state })];
    const page = await open(t, board({ posts }), "/social?section=Posts");
    await page.getByText(text, { exact: true }).first().waitFor();
    assert.equal(await page.getByText(text, { exact: true }).count(), 2);
  });
```

Run: `bun run build && node --test apps/web/test/social-quick-fixes.test.mjs`
Expected: the four new tests fail.

- [ ] **Step 2: Replace the status pill in `page.tsx`**

- When `!b.durable`: `<details className="demo-note"><summary>Demo</summary>…</details>` with the text `Posts and accounts are kept in memory and cleared when the API restarts.` When `!b.live`, add ` Nothing is posted for you.`
- When `b.live`: `<span className="pill">Live controls enabled</span>`.
- Give the summary the current pill colours in `workspace.css`, with a 44 px tap height. Extend the existing `.composing .studio-top .pill` order rule to `.demo-note`.

- [ ] **Step 3: Use `postedStatus(b.posts, p.plan)` in `queue.tsx`** in place of the "destinations recorded in this view" block. Keep its `!calendar && !production` condition. Count from `b.posts`, not `filtered`.

- [ ] **Step 4: Replace the rendition labels**

| File | Today | New |
|---|---|---|
| `queue.tsx` | `N renditions reviewed` | `N of {linked.length} versions reviewed` |
| `queue.tsx` | `Approve or discard rendition changes before changing delivery.` | `Approve or discard video changes before changing delivery.` |
| `video.tsx` | `Account rendition` | `Version for this account` |
| `video.tsx` | `Preview and approve rendition` | `Preview and approve this version` |
| `video.tsx` | `Discard pending rendition settings for NAME?` | `Discard unsaved video changes for NAME?` |
| `video.tsx` | `Discard rendition changes` | `Discard video changes` |
| `video.tsx` | `confirm this rendition for` | `confirm this version for` |
| `video.tsx` | `Approve rendition` | `Approve this version` |

Make the same replacements for the selectors in `social-video-smoke.mjs` and for the wording in steps 5 to 8 of `docs/social-video.md`.

- [ ] **Step 5: Verify**

Run: `bun run build && node --test apps/web/test/social-quick-fixes.test.mjs apps/web/test/social-browser.test.mjs`
Expected: all pass.
Run: `node --test apps/web/test/social-video-smoke.mjs`
Expected: pass. It needs FFmpeg and a browser that plays H.264. If either is missing, report it as not run.

- [ ] **Step 6: Commit** `feat(social): use plain words for status and versions`

---

### Task 3: Compact counts

**Files:**
- Modify: `social/page.tsx` (the `grid stats` block for Posts and Calendar), `social/workspace.css`
- Test: `apps/web/test/social-quick-fixes.test.mjs`

**Interfaces:**
- Consumes: the test helpers from Task 1.

- [ ] **Step 1: Write the failing tests**

```js
const chips = (page) => page.getByRole("group", { name: "Post counts" }).getByRole("button");

test("count chips hide zeros, stay on one line and toggle the filter", async (t) => {
  const posts = [
    delivery(),
    delivery({ id: "p2", plan: "b", title: "Basil", state: "recorded" }),
    delivery({ id: "p3", plan: "c", title: "Thyme", state: "scheduled" }),
  ];
  const page = await open(t, board({ posts }), "/social?section=Posts");
  await chips(page).first().waitFor();
  assert.deepEqual(await chips(page).allTextContents(),
    ["Drafts · 1", "Scheduled · 1", "Due now · 1", "Recorded · 1"]);
  const tops = await chips(page).evaluateAll((all) =>
    all.map((el) => el.getBoundingClientRect().top));
  assert.equal(new Set(tops).size, 1);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const drafts = page.getByRole("button", { name: "Drafts · 1", exact: true });
  await drafts.click();
  assert.equal(await drafts.getAttribute("aria-pressed"), "true");
  assert.equal(await page.getByLabel("Status filter").inputValue(), "draft");
  await page.getByRole("heading", { name: "Basil" }).waitFor({ state: "detached" });
  await drafts.click();
  assert.equal(await page.getByLabel("Status filter").inputValue(), "");
  await page.getByRole("heading", { name: "Basil" }).waitFor();
});
test("an active chip stays when its count is zero", async (t) => {
  const page = await open(t, board({ posts: [delivery()] }),
    "/social?section=Posts&status=recorded");
  await page.getByText("No matching posts").waitFor();
  assert.deepEqual(await chips(page).allTextContents(), ["Drafts · 1", "Recorded · 0"]);
});
test("a board without posts shows no counts", async (t) => {
  const page = await open(t, board(), "/social?section=Posts");
  await page.getByText("No matching posts").waitFor();
  assert.equal(await page.getByRole("group", { name: "Post counts" }).count(), 0);
});
```

Run: `bun run build && node --test apps/web/test/social-quick-fixes.test.mjs`
Expected: the first two new tests fail. The third already passes and guards the empty case.

- [ ] **Step 2: Replace the tiles.** Render `<div className="count-chips" role="group" aria-label="Post counts">` with a button per visible count and nothing when none is visible. Keep the order, labels and the existing production, campaign and due counting. Button text is one string, `name + " · " + count`. Each has `aria-pressed={status === s}`; clicking sets the filter, or clears it when it is already active.

In `workspace.css`, `.count-chips` is a non-wrapping flex row with a 6 px gap that scrolls sideways inside itself, with enough padding for the focus outline. Buttons do not shrink, use 13 px text and pill corners, and show the accent colour when pressed. Leave `.stats` alone, the Overview uses it.

- [ ] **Step 3: Verify**

Run: `bun run build && node --test apps/web/test/social-quick-fixes.test.mjs apps/web/test/social-browser.test.mjs`
Expected: all pass.

- [ ] **Step 4: Commit** `feat(social): replace count tiles with filter chips`

---

### Task 4: Empty Analytics

**Files:**
- Modify: `social/reports.tsx`, `social/campaign-tools.tsx` (`Coverage`), `social/page.tsx` (the `Reports` element)
- Test: `apps/web/test/social-quick-fixes.test.mjs`

**Interfaces:**
- Consumes: the test helpers from Task 1.
- Produces: two new `Reports` props, `filtered: boolean` and `openPosts: () => void`. `page.tsx` passes `!!(brand || account)` and a function that calls `go("Posts")` and `limit("")`.

- [ ] **Step 1: Write the failing tests**

```js
test("empty Analytics says what to do next", async (t) => {
  const page = await open(t, board({ posts: [delivery()] }), "/social?section=Analytics");
  await page.getByRole("heading", { name: "No posted links yet" }).waitFor();
  assert.equal(await page.getByRole("progressbar").count(), 0);
  assert.equal(await page.getByRole("button", { name: "24 hours" }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Download private report" }).count(), 0);
  await page.getByText("Import historical post by URL").waitFor();
  await page.getByRole("button", { name: "Open Posts", exact: true }).click();
  await page.getByRole("heading", { name: "Mint" }).waitFor();
});
test("a filtered empty Analytics does not claim nothing was posted", async (t) => {
  const page = await open(t, board({ posts: [delivery({ state: "recorded" })] }),
    "/social?section=Analytics&account=two");
  await page.getByRole("heading", { name: "No posted links in this selection" }).waitFor();
  await page.getByLabel("Account filter").selectOption("one");
  await page.getByRole("progressbar").waitFor();
});
test("a campaign without a recorded post shows no progress bar", async (t) => {
  const page = await open(t, board({ posts: [delivery({ campaign: "Spring" })] }),
    "/social?section=Campaigns");
  await page.getByText("No recorded posts to measure yet.").waitFor();
  assert.equal(await page.getByRole("progressbar").count(), 0);
});
```

Run: `bun run build && node --test apps/web/test/social-quick-fixes.test.mjs`
Expected: the three new tests fail.

- [ ] **Step 2: Implement**

- `Reports`: when `posts` is empty, render the import form followed by one `.box` in place of everything below it. Heading: `No posted links yet`, or `No posted links in this selection` when `filtered`. Text: `After you post, open Manage post on the draft or reminder and record its public link. Return 24 hours later to enter views and interactions.` Button: `Open Posts`.
- `Coverage`: when `c.total` is 0, render only `<p>No recorded posts to measure yet.</p>` inside `.coverage`. Otherwise use `max={c.total}`.

- [ ] **Step 3: Verify**

Run: `bun run build && node --test apps/web/test/social-quick-fixes.test.mjs apps/web/test/social-browser.test.mjs`
Expected: all pass.

- [ ] **Step 4: Commit** `feat(social): explain empty analytics`

---

### Task 5: First visit

**Files:**
- Modify: `social/accounts.tsx` (`Setup`)
- Test: `apps/web/test/social-quick-fixes.test.mjs`

**Interfaces:**
- Consumes: the test helpers from Task 1.

- [ ] **Step 1: Write the failing tests**

```js
const setup = (page) => page.getByRole("button", { name: "Guided setup", exact: true });

test("a first visit opens guided setup and closes it after the first account", async (t) => {
  const data = board({ brands: [], accounts: [] });
  const page = await open(t, data);
  await page.getByRole("heading", { name: "Set up your first account" }).waitFor();
  assert.equal(await setup(page).getAttribute("aria-expanded"), "true");
  assert.equal(await page.getByLabel("Setup destination").count(), 0);
  assert.equal(
    await page.getByRole("link", { name: "Try the demo first" }).getAttribute("href"),
    "/social/demo");
  data.brands = ["Example"];
  await page.getByLabel("Brand name").fill("Example");
  await page.getByRole("button", { name: "Add brand" }).click();
  await page.getByLabel("Handle or Page name").fill("one");
  assert.equal(await setup(page).getAttribute("aria-expanded"), "true");
  data.accounts = [account("one")];
  await page.getByRole("button", { name: "Add account" }).click();
  await page.getByRole("button", { name: "Pause account" }).waitFor();
  assert.equal(await setup(page).getAttribute("aria-expanded"), "false");
});
test("a brand without accounts is not a first visit when other accounts exist", async (t) => {
  const page = await open(t, board({ brands: ["Example", "Garden"] }),
    "/social?section=Accounts");
  await page.getByLabel("Brand filter").selectOption("Garden");
  assert.equal(await setup(page).getAttribute("aria-expanded"), "false");
  assert.equal(
    await page.getByRole("heading", { name: "Set up your first account" }).count(), 0);
});
```

Run: `bun run build && node --test apps/web/test/social-quick-fixes.test.mjs`
Expected: the first new test fails. The second already passes and guards the filter case.

- [ ] **Step 2: Implement in `Setup`**

- `const first = !board.accounts.length`. Use `board.accounts`, not the filtered `accounts` prop.
- Hold the creator's own choice as `boolean | undefined`, starting `undefined`. The section is open when that choice is true, or when it is undefined and `first` is true. `setup=1` sets the choice to true, as it does today.
- When open and `first`, show this in place of the three-step content:
  - Heading `Set up your first account`
  - `An account here is a planning profile. Adding one does not connect to the network or post anything.`
  - Ordered list: `Create a brand below.` and `Add an account to that brand.`
  - `Keep passwords and tokens out of profile fields.`
  - Link `Try the demo first` to `/social/demo`, opening a new tab with `rel="noopener"`

- [ ] **Step 3: Verify**

Run: `bun run build && node --test apps/web/test/social-quick-fixes.test.mjs apps/web/test/social-browser.test.mjs`
Expected: all pass, including "P7 guided setup reviews an existing account".

- [ ] **Step 4: Commit** `feat(social): open guided setup on a first visit`

---

### Task 6: Remove Quick tags and run every check

**Files:**
- Modify: `social/composer.tsx` (`Variant`), `docs/SOCIAL-PLAN.md` (row U7)
- Test: `apps/web/test/social-quick-fixes.test.mjs`

**Interfaces:**
- Consumes: the test helpers from Task 1.

- [ ] **Step 1: Write the failing test**

```js
test("the composer offers no tags made from common words", async (t) => {
  const page = await open(t, board());
  await page.getByRole("button", { name: "＋ New post" }).click();
  await page.getByLabel("Starting copy").fill("We converted it. Here is how.");
  await page.getByLabel("Instagram · one · English").check();
  await page.getByRole("button", { name: "Suggest hashtags" }).waitFor();
  assert.equal(await page.getByText("Quick tags").count(), 0);
  assert.equal(await page.getByRole("button", { name: /^#/ }).count(), 0);
});
```

Run: `bun run build && node --test apps/web/test/social-quick-fixes.test.mjs`
Expected: the new test fails.

- [ ] **Step 2: Delete the `tags` constant and the Quick tags row.** In row U7 change `Local quick tags, optional model prompts` to `Optional model prompts`, and add `Local quick tags were removed in SPEC-023.` to its second column.

- [ ] **Step 3: Run every check from the repository root**

Run: `bun run lint && bun run type-check && bun run build && bun run test`
Expected: all pass. Two oversized storyboard entry cases are known to time out on a busy Mac. If one does, rerun its file alone and report both results.

- [ ] **Step 4: Look at the result.** Open Posts, Calendar, Analytics and an empty studio at 390 px and 1280 px with synthetic data. Check that no text is cut off and that the first post starts higher than before, when it began at about 660 px.

- [ ] **Step 5: Commit** `feat(social): remove quick tags`
