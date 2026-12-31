import { useEffect, useId, useRef, useState } from "react";

/** A button that opens a short list of actions. */
export function Menu({
  label,
  name,
  items,
}: {
  label: string;
  /** What the button is for, such as "Improve Mint". */
  name: string;
  items: [label: string, action: () => void][];
}) {
  const [open, show] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // Safari does not focus a clicked button, so closing cannot rely on focus.
  useEffect(() => {
    if (!open) return;
    list.current?.scrollIntoView({ block: "nearest" });
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) show(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      show(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  function close() {
    show(false);
    button.current?.focus();
  }
  return (
    <div
      className="menu"
      ref={root}
      onBlur={(e) => {
        // Focus leaving for nowhere is a pointer press, handled above.
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget))
          show(false);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-label={name}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => show(!open)}
      >
        {label}
      </button>
      {open && (
        <div ref={list} id={id} className="menu-items">
          {items.map(([text, action]) => (
            <button
              key={text}
              type="button"
              onClick={() => {
                // Focus the button first, so a dialog returns there on closing.
                close();
                action();
              }}
            >
              {text}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
