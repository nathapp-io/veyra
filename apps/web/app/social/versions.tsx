import { useCallback, useEffect, useRef, useState } from "react";
import type {
  Account,
  PostVersion,
  VersionsPreview,
} from "@veyra/contracts";
import { captionNote } from "./caption-length";
import { networks, request } from "./shared";

const codes: Record<string, string> = {
  English: "en",
  Malay: "ms",
  "Chinese (Simplified)": "zh-Hans",
};

/** A version with what it was written from, which may have changed since. */
export type WaitingVersion = PostVersion & { copy: string; language: string };

/** What to look at before using a version. */
export function versionWarnings(
  a: Account,
  v: WaitingVersion,
  copy: string,
): string[] {
  if (v.text === null) return [];
  const { note, warn } = captionNote(a.network, v.text);
  const list = (label: string, items: string[]) =>
    items.length ? [label + ": " + items.join(", ")] : [];
  return [
    // The other checks compare with that earlier copy, so this comes first.
    ...(v.copy === copy ? [] : ["Written from earlier starting copy"]),
    ...(v.language === a.language
      ? []
      : ["Written in " + v.language + ", before the language changed"]),
    ...(warn ? [note] : []),
    ...list("Numbers not in the starting copy", v.numbers),
    ...list("Links not in the starting copy", v.links),
    ...list("Links it left out", v.lost),
    ...list("Uses words this brand avoids", v.avoided),
  ];
}

/** One version under the caption it could replace. */
export function VersionPanel({
  a,
  version,
  copy,
  onUse,
  onDismiss,
}: {
  a: Account;
  version: WaitingVersion;
  /** The starting copy as it is now. */
  copy: string;
  onUse: () => void;
  onDismiss: () => void;
}) {
  const warnings = versionWarnings(a, version, copy);
  return (
    <section className="version" aria-label={"Version for " + a.name}>
      <h4>Version from AI</h4>
      {version.text === null ? (
        <p>The model gave no usable version for this account.</p>
      ) : (
        <p className="improved" lang={codes[version.language]}>
          {version.text}
        </p>
      )}
      {warnings.length > 0 && (
        <ul className="version-warnings">
          {warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      <div className="line">
        {version.text !== null && (
          <button type="button" className="primary" onClick={onUse}>
            Use this
          </button>
        )}
        <button type="button" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </section>
  );
}

/** The one review of a request that writes several versions. */
export function VersionsDialog({
  title,
  text,
  accounts,
  secret,
  onClose,
  onVersions,
}: {
  title: string;
  text: string;
  accounts: Account[];
  secret: string;
  onClose: () => void;
  onVersions: (versions: PostVersion[]) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const waiting = useRef(false);
  const [preview, show] = useState<VersionsPreview>();
  const [busy, wait] = useState("");
  const [error, warn] = useState("");
  // The dialog is modal, so what it was opened with cannot change behind it.
  const input = useRef({ title, text, accounts: accounts.map((a) => a.id) });

  const run = useCallback(async (label: string, call: () => Promise<void>) => {
    if (waiting.current) return;
    waiting.current = true;
    // The button is about to be disabled or removed, which drops focus.
    heading.current?.focus();
    wait(label);
    warn("");
    try {
      await call();
    } catch (cause) {
      warn(cause instanceof Error ? cause.message : "Try again.");
    } finally {
      waiting.current = false;
      wait("");
    }
  }, []);
  const load = useCallback(
    () =>
      run("Preparing the request…", async () => {
        show(undefined);
        show(
          await request<VersionsPreview>(
            "social/versions/preview",
            secret,
            input.current,
          ),
        );
      }),
    [run, secret],
  );
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    heading.current?.focus();
    void load();
    return () => el.close();
  }, [load]);

  // Back hides the composer, and a hidden modal would block the whole page.
  const closed = useRef(onClose);
  closed.current = onClose;
  useEffect(() => {
    const back = () => closed.current();
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);

  function close() {
    if (!waiting.current) onClose();
  }
  const brand = preview?.brand;
  return (
    <dialog
      ref={dialog}
      className="box dialog versions-dialog"
      aria-labelledby="versions-heading"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      // Browsers may close on a repeated Escape without asking.
      onClose={() => {
        if (waiting.current) dialog.current?.showModal();
      }}
    >
      <h2 id="versions-heading" ref={heading} tabIndex={-1}>
        Review versions request
      </h2>
      <p>
        One request writes a version for each account. Nothing is saved or
        posted. Account names are not sent. Remove personal information before
        sending.
      </p>
      <ul>
        {accounts.map((a) => (
          <li key={a.id}>
            {networks[a.network]} · {a.name} · {a.language}
          </li>
        ))}
      </ul>
      {preview && (
        <>
          <p>
            Model: {preview.model.provider} · {preview.model.modelId}
          </p>
          {brand ? (
            <section aria-label="Brand being sent">
              <h3>
                Brand: {brand.name}, version {brand.revision}
              </h3>
              {brand.voice && <p>Voice: {brand.voice}</p>}
              {brand.readers && <p>Readers: {brand.readers}</p>}
              {brand.examples.length > 0 && (
                <>
                  <p>Example posts, for style only:</p>
                  <ul>
                    {brand.examples.map((example, i) => (
                      <li key={i}>{example}</li>
                    ))}
                  </ul>
                </>
              )}
              {brand.avoidWords.length > 0 && (
                <p>Words to avoid: {brand.avoidWords.join(", ")}</p>
              )}
              {brand.avoidTopics && <p>Topics to avoid: {brand.avoidTopics}</p>}
              {brand.hashtags && <p>Hashtags: {brand.hashtags.join(" ")}</p>}
            </section>
          ) : (
            <p>
              No brand profile named {accounts[0]?.brand} is used. Add one in{" "}
              <a href="/brands" target="_blank" rel="noopener">
                Brands
              </a>
              .
            </p>
          )}
          <h3>Exact request</h3>
          <pre tabIndex={0} aria-label="Exact request">
            {preview.prompt}
          </pre>
        </>
      )}
      <p role="status">{busy}</p>
      {error && <p role="alert">{error}</p>}
      <div className="line">
        <button
          type="button"
          className="primary"
          disabled={!preview || !!busy}
          onClick={() =>
            void run("Waiting for the model…", async () => {
              const versions = await request<PostVersion[]>(
                "social/versions",
                secret,
                { token: preview!.token, confirmed: true },
              );
              onVersions(versions);
            })
          }
        >
          Send to model
        </button>
        {error && (
          <button type="button" disabled={!!busy} onClick={() => void load()}>
            Preview again
          </button>
        )}
        <button type="button" disabled={!!busy} onClick={close}>
          Close
        </button>
      </div>
    </dialog>
  );
}
