// Rows the creator set aside, kept in this browser as keys of ids and versions.
const name = "veyra.review.skipped";

/** Damaged or refused storage reads as nothing skipped. */
export function readSkips(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(name) ?? "[]");
    return Array.isArray(value) ? value.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}
/** False when the browser cannot keep them. */
export function writeSkips(keys: string[]): boolean {
  try {
    localStorage.setItem(name, JSON.stringify(keys));
    return true;
  } catch {
    return false;
  }
}
