import { useId, useRef, useState } from "react";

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
  function close() {
    show(false);
    button.current?.focus();
  }
  return (
    <div
      className="menu"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) show(false);
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        close();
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
        <div id={id} className="menu-items">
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
