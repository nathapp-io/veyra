import { useRef, useState } from "react";
import type { Account } from "@veyra/contracts";
import { captionNote } from "./caption-length";
import { VersionPanel, type WaitingVersion } from "./versions";
import type { useAsset } from "./library";
import { Platform } from "./demo/visuals";
import { Menu } from "./menu";
import { networks, type Ask } from "./shared";
import { adapted, withHashtags, type Merge } from "./suggestion";

/** One destination of the post being written: its text, time and live preview. */
export function AccountCard({
  a,
  draft,
  update,
  setCaption,
  reset,
  ask,
  attached,
  version,
  copy,
  onUse,
  onDismiss,
  onUndo,
}: {
  a: Account;
  draft: { caption: string; at: string };
  update: (draft: { caption: string; at: string }) => void;
  /** Change only the caption, whatever else changed since a request opened. */
  setCaption: (caption: string) => void;
  reset: () => void;
  ask: Ask;
  attached?: ReturnType<typeof useAsset>;
  version?: WaitingVersion;
  /** The starting copy as it is now. */
  copy: string;
  onUse: () => void;
  onDismiss: () => void;
  /** Present while a used version has not been edited. */
  onUndo?: () => void;
}) {
  const { caption } = draft;
  const [shown, show] = useState(false);
  const text = useRef<HTMLTextAreaElement>(null);
  const improve = (request: string, merge: Merge) =>
    ask(request + "\n" + caption, {
      caption,
      merge,
      apply: (next) => {
        setCaption(next);
        requestAnimationFrame(() => text.current?.focus());
      },
    });
  // The button that was used disappears, so focus goes to the caption.
  const then = (action: () => void) => () => {
    action();
    requestAnimationFrame(() => text.current?.focus());
  };
  const length = captionNote(a.network, caption);
  const where = networks[a.network] + " in " + a.language;
  return (
    <div
      className="box account-card"
      role="group"
      aria-label={"Post for " + a.name + " on " + networks[a.network]}
    >
      <div className="card-heading">
        <h3>
          <Platform network={a.network} /> {networks[a.network]} · {a.name}
        </h3>
        <span className="language">{a.language}</span>
        <Menu
          label="⋯"
          name={"More for " + a.name}
          items={[
            [
              "Reset to starting values",
              () => {
                if (
                  confirm(
                    "Replace this caption and time with the starting values?",
                  )
                )
                  reset();
              },
            ],
          ]}
        />
      </div>
      <div className="card-editor">
        <label>
          Caption<span className="visually-hidden"> for {a.name}</span>
          <textarea
            ref={text}
            name={a.id}
            required
            value={caption}
            onChange={(e) => update({ ...draft, caption: e.target.value })}
          />
        </label>
        <p className="caption-length" data-warn={length.warn}>
          {length.note}
        </p>
        {onUndo && (
          <p className="line">
            Version used.{" "}
            <button type="button" onClick={then(onUndo)}>
              Undo
            </button>
          </p>
        )}
        {version && (
          <VersionPanel
            a={a}
            version={version}
            copy={copy}
            onUse={then(onUse)}
            onDismiss={then(onDismiss)}
          />
        )}
        <div className="card-actions">
          <label>
            Time<span className="visually-hidden"> for {a.name}</span>
            <input
              name={"at" + a.id}
              type="datetime-local"
              required
              value={draft.at}
              onChange={(e) => update({ ...draft, at: e.target.value })}
            />
          </label>
          <Menu
            label="Improve ▾"
            name={"Improve " + a.name}
            items={[
              [
                "Adapt for this account",
                () =>
                  improve(
                    "Adapt the following copy for " +
                      where +
                      ". Preserve factual claims. Return only the caption.",
                    adapted,
                  ),
              ],
              [
                "Suggest hashtags",
                () =>
                  improve(
                    "Suggest three relevant hashtags for " +
                      where +
                      ". Return only hashtags.",
                    withHashtags,
                  ),
              ],
            ]}
          />
        </div>
      </div>
      <button
        type="button"
        className="preview-toggle"
        aria-expanded={shown}
        onClick={() => show(!shown)}
      >
        {shown ? "Hide preview" : "Show preview"}
      </button>
      <div className={"card-preview" + (shown ? " shown" : "")}>
        <p>Approximate {networks[a.network]} preview</p>
        <article className={"variant " + a.network}>
          <b>{a.name}</b>
          {["facebook", "x"].includes(a.network) && <p>{caption}</p>}
          {(attached || ["instagram", "tiktok"].includes(a.network)) && (
            <div>
              {attached ? (
                attached.src ? (
                  attached.movie ? (
                    <video
                      aria-label="Video preview"
                      src={attached.src}
                      controls
                      playsInline
                      preload="none"
                    />
                  ) : (
                    <img src={attached.src} alt="Media in post" />
                  )
                ) : attached.error ? (
                  "Media unavailable"
                ) : (
                  "Loading…"
                )
              ) : (
                "Add media when posting"
              )}
            </div>
          )}
          {!["facebook", "x"].includes(a.network) && <p>{caption}</p>}
        </article>
      </div>
    </div>
  );
}
