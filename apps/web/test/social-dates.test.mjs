import test from "node:test";
import assert from "node:assert/strict";
import {
  clock,
  dateRange,
  dayLabel,
  weekRange,
  when,
} from "../app/social/dates.ts";

const now = Date.parse("2026-12-31T04:00:00Z");

test("times read in Malaysia time with the year only when it differs", () => {
  assert.equal(when("2026-12-31T04:45:00.000Z", now), "Thu 31 Dec, 12:45 pm");
  assert.equal(
    when(Date.parse("2026-12-31T04:45:00Z"), now),
    "Thu 31 Dec, 12:45 pm",
  );
  assert.equal(
    when("2025-04-02T01:00:00.000Z", now),
    "Wed 2 Apr 2025, 9:00 am",
  );
  assert.equal(dayLabel("2026-12-31T04:45:00.000Z", now), "Thu 31 Dec");
});
test("the Malaysian day decides the date and the current year", () => {
  assert.equal(
    when("2026-12-31T17:30:00.000Z", now),
    "Fri 1 Jan 2027, 1:30 am",
  );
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
