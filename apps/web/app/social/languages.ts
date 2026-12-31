/** The languages the studio writes for. Older accounts may name another one. */
export const languages = ["English", "Malay", "Chinese (Simplified)"];

/** The choices for one account, with a current language outside the list first. */
export function languageChoices(current?: string) {
  return current && !languages.includes(current)
    ? [current, ...languages]
    : languages;
}
