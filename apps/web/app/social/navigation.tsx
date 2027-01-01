/** Social sections grouped by job. A group opens its first section. */
export const groups = [
  ["Overview", ["Overview"]],
  ["Plan", ["Calendar", "Weekly plan", "Campaigns", "Ideas"]],
  ["Create", ["Posts", "Media"]],
  ["Engage", ["Inbox"]],
  ["Learn", ["Analytics", "Weekly brief", "Experiments"]],
  ["Settings", ["Accounts", "Automatic reminders"]],
] as const;
export type Section = (typeof groups)[number][1][number];

export const isSection = (value: string | null): value is Section =>
  groups.some(([, sections]) => sections.some((s) => s === value));

export function SocialNav({
  tab,
  open,
  conversations,
}: {
  tab: Section | "Compose";
  open: (section: Section) => void;
  conversations: number;
}) {
  // An unfinished post is not a section of its own. It belongs to Create.
  const [group, sections] = groups.find(([name, items]) =>
    tab === "Compose" ? name === "Create" : items.some((s) => s === tab),
  )!;
  return (
    <>
      <div className="tabs" role="navigation" aria-label="Social workspace">
        {groups.map(([name, [first]]) => (
          <button
            key={name}
            aria-pressed={name === group}
            onClick={() => open(first)}
          >
            {name === "Engage" && conversations > 0
              ? name + " · " + conversations
              : name}
          </button>
        ))}
      </div>
      {sections.length > 1 && (
        <div
          className="sections"
          role="navigation"
          aria-label={group + " sections"}
        >
          {sections.map((s) => (
            <button key={s} aria-pressed={s === tab} onClick={() => open(s)}>
              {s}
            </button>
          ))}
        </div>
      )}
      {tab !== "Compose" && (
        <h2
          className={
            "section-title" + (sections.length > 1 ? " visually-hidden" : "")
          }
        >
          {tab}
        </h2>
      )}
    </>
  );
}
