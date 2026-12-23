/**
 * Test-only stand-in for the shared SuggestionPanel. The spy browser bundle
 * aliases the real module to this file, so mounting it records the props the
 * real Studio and ResearchPanel pass (notably `kind`) and its Explore button
 * records that the open action reached the shared panel.
 */
import { useEffect } from "react";

type SpyProps = {
  kind: "topic" | "source" | "claim";
  disabled: boolean;
  applyDisabled?: boolean;
  onApply: (text: string) => void;
};

type SpyLog = {
  mounts: { kind: string; disabled: boolean }[];
  opened: string[];
};

const NAMES: Record<SpyProps["kind"], string> = {
  topic: "Explore ideas",
  source: "Explore citations",
  claim: "Explore claims",
};

export function SuggestionPanel({ kind, disabled }: SpyProps) {
  useEffect(() => {
    const log = (window as unknown as { __suggestionSpy: SpyLog }).__suggestionSpy;
    log.mounts.push({ kind, disabled });
  }, [kind, disabled]);
  return (
    <section className="suggestion-panel" aria-label={NAMES[kind]}>
      <button
        type="button"
        onClick={() =>
          (window as unknown as { __suggestionSpy: SpyLog }).__suggestionSpy.opened.push(kind)
        }
      >
        {NAMES[kind]}
      </button>
    </section>
  );
}
