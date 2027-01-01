"use client";
import { useState, type ReactNode } from "react";
import { AiDialog } from "./ai-dialog";

const icons = {
  Review: "M4 5h10M4 12h7M4 19h7M14 16l2.5 2.5L21 13",
  Topics: "M4 5h7v7H4zM13 5h7v7h-7zM4 14h7v5H4zM13 14h7v5h-7z",
  Archive: "M4 7h16v13H4zM3 4h18v3H3zM9 12h6",
  Brands: "M3 12V4h8l10 10-8 8zM7.5 8h.01",
  "Social studio": "M4 4h16v13H9l-5 4zM8 9h8M8 13h5",
  "Nax-AI":
    "M12 3v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.1 2.1m8.6 8.6 2.1 2.1m0-12.8-2.1 2.1m-8.6 8.6-2.1 2.1M8 9h8v6H8z",
};

/**
 * The one navigation for every page. The topic studio passes onCollection to
 * switch in place. Everywhere else the items are plain links, not next/link:
 * a full page load lets the browser warn about unsaved work.
 */
export function Rail({
  current,
  exact = true,
  onCollection,
  disabled = false,
}: {
  current: "review" | "topics" | "archive" | "brands" | "social";
  /** False when a page inside the area is open, such as one topic. */
  exact?: boolean;
  onCollection?: (which: "active" | "archived") => void;
  /** True while a save would make switching in place do nothing. */
  disabled?: boolean;
}) {
  const [ai, setAi] = useState(false);
  const state = (area: typeof current, extra = "") =>
    area === current
      ? {
          className: ("selected " + extra).trim(),
          "aria-current": exact ? ("page" as const) : ("true" as const),
        }
      : { className: extra || undefined };
  const face = (name: keyof typeof icons): ReactNode => (
    <>
      <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d={icons[name]} />
      </svg>
      {name}
    </>
  );
  return (
    <>
      <aside id="studio-rail">
        <div className="brand">
          <img src="/icon.svg" width={36} height={36} alt="" />
          <span>Veyra</span>
        </div>
        <nav aria-label="Main">
          <a href="/review" {...state("review")}>
            {face("Review")}
          </a>
          {onCollection ? (
            <>
              <button
                type="button"
                {...state("topics")}
                disabled={disabled}
                onClick={() => onCollection("active")}
              >
                {face("Topics")}
              </button>
              <button
                type="button"
                {...state("archive", "wide-only")}
                disabled={disabled}
                onClick={() => onCollection("archived")}
              >
                {face("Archive")}
              </button>
            </>
          ) : (
            <>
              <a href="/" {...state("topics")}>
                {face("Topics")}
              </a>
              <a href="/?archive=1" {...state("archive", "wide-only")}>
                {face("Archive")}
              </a>
            </>
          )}
          <a href="/brands" {...state("brands")}>
            {face("Brands")}
          </a>
          <a href="/social" {...state("social")}>
            {face("Social studio")}
          </a>
          <button type="button" onClick={() => setAi(true)}>
            {face("Nax-AI")}
          </button>
        </nav>
      </aside>
      {ai && <AiDialog onClose={() => setAi(false)} />}
    </>
  );
}
