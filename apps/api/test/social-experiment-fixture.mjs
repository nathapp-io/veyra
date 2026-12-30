import { sample } from "./social-fixture.mjs";
export const plan = {
  account: "a0",
  name: "Opening test",
  variable: "hook",
  format: "Post",
  baselineHour: 9,
  baselineHook: "Statement",
  outcome: "Interactions per 100 views",
  definition: "Likes and comments",
  hours: 24,
  target: 3,
};
export function reminders(timing = false) {
  const b = sample();
  b.posts = Array.from({ length: 6 }, (_, i) => ({
    id: "r" + i,
    account: "a0",
    title: "Garden " + i,
    text: "Basil guide " + i,
    plan: "plan" + i,
    state: "scheduled",
    metrics: [],
    history: [],
    at: new Date(
      Date.UTC(2030, 0, i + 1, timing && i % 2 ? 10 : 1, 15),
    ).toISOString(),
  }));
  b.inbox = [];
  return b;
}
