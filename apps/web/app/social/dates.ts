// Date wording for the Social studio. Malaysia is UTC+8 all year, so shift the
// instant and read UTC fields. The browser time zone and Intl never matter.
const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const months = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const malaysia = (at: string | number) =>
  new Date(new Date(at).getTime() + 8 * 3600000);
const date = (d: Date, year: boolean) =>
  d.getUTCDate() +
  " " +
  months[d.getUTCMonth()] +
  (year ? " " + d.getUTCFullYear() : "");

export function clock(at: string | number) {
  const d = malaysia(at);
  const hour = d.getUTCHours();
  return (
    (hour % 12 || 12) +
    ":" +
    String(d.getUTCMinutes()).padStart(2, "0") +
    (hour < 12 ? " am" : " pm")
  );
}
export function dayLabel(at: string | number, now = Date.now()) {
  const d = malaysia(at);
  return (
    days[d.getUTCDay()] +
    " " +
    date(d, d.getUTCFullYear() !== malaysia(now).getUTCFullYear())
  );
}
export const when = (at: string | number, now = Date.now()) =>
  dayLabel(at, now) + ", " + clock(at);

// Calendar dates (YYYY-MM-DD) are already Malaysian days, so they are not shifted.
export function dateRange(from: string, to: string, now = Date.now()) {
  const first = new Date(from);
  const year = first.getUTCFullYear() !== malaysia(now).getUTCFullYear();
  return date(first, year) + " to " + date(new Date(to), year);
}
export const weekRange = (week: string, now = Date.now()) =>
  dateRange(
    week,
    new Date(Date.parse(week) + 6 * 86400000).toISOString().slice(0, 10),
    now,
  );
