"use client";

import { useEffect, useId, useRef, useState } from "react";

/**
 * One confirmed review target the studio may offer as a copyable launcher
 * command: the eligible saved Post head or the displayed actionable ready cut.
 * Only immutable identities and the displayed revision number appear here;
 * origin, secrets and saved content are never part of a launch target.
 */
export type ReviewLaunchTarget =
  | {
      kind: "Post";
      topicId: string;
      revisionId: string;
      revisionNumber: number;
    }
  | {
      kind: "Video";
      topicId: string;
      revisionId: string;
      jobId: string;
      revisionNumber: number;
    };

/** The same UUID rules the US-003 launcher validates before binding. */
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function validRevisionNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

/**
 * The exact launcher invocation for one confirmed target, or null while any
 * identity, revision number or kind is not something the launcher accepts.
 * The command carries only validated UUIDs: no origin, path, secret or saved
 * content ever reaches it.
 */
export function launchCommand(target: ReviewLaunchTarget | null): string | null {
  if (target === null) return null;
  if (!validUuid(target.topicId) || !validUuid(target.revisionId)) return null;
  if (!validRevisionNumber(target.revisionNumber)) return null;
  if (target.kind === "Post") {
    return `bun run review --post ${target.topicId} ${target.revisionId}`;
  }
  if (!validUuid(target.jobId)) return null;
  return `bun run review --cut ${target.topicId} ${target.revisionId} ${target.jobId}`;
}

type CopyFeedback = {
  command: string;
  kind: "copied" | "error";
  text: string;
};

const COPIED_FEEDBACK =
  "Command copied. Paste it in a terminal opened in apps/web with VEYRA_REVIEW_ORIGIN set to your private HTTPS origin.";
const DENIED_FEEDBACK =
  "Could not copy automatically. Select the command and run it from the apps/web working directory with VEYRA_REVIEW_ORIGIN set to your private HTTPS origin.";

/**
 * One copyable private-review launcher command. The command is rendered as
 * selectable text, copying uses only the local clipboard and never starts a
 * server, sends a request or writes a decision. A denied clipboard leaves the
 * selectable command in place with accessible setup feedback.
 */
export function ReviewLaunch({
  target,
}: {
  target: ReviewLaunchTarget | null;
}) {
  const command = launchCommand(target);
  const inputId = useId();
  const commandRef = useRef<HTMLPreElement>(null);
  const [feedback, setFeedback] = useState<CopyFeedback | null>(null);

  // A new target starts with no stale copy outcome from the previous one.
  useEffect(() => {
    setFeedback(null);
  }, [command]);

  if (target === null || command === null) return null;

  async function copy() {
    if (command === null) return;
    const sent = command;
    try {
      const clipboard =
        typeof navigator !== "undefined" ? navigator.clipboard : undefined;
      if (!clipboard || typeof clipboard.writeText !== "function") {
        throw new Error("Clipboard unavailable");
      }
      await clipboard.writeText(sent);
      setFeedback({ command: sent, kind: "copied", text: COPIED_FEEDBACK });
    } catch {
      setFeedback({ command: sent, kind: "error", text: DENIED_FEEDBACK });
    }
  }

  const isCut = target.kind === "Video";
  const visibleFeedback =
    feedback !== null && feedback.command === command ? feedback : null;

  return (
    <section
      className="review-launch"
      data-role="review-launch"
      data-kind={isCut ? "cut" : "post"}
      data-topic-id={target.topicId}
      data-revision-id={target.revisionId}
      data-revision-number={String(target.revisionNumber)}
      {...(isCut ? { "data-job-id": target.jobId } : {})}
      aria-label="Private phone review launch"
    >
      <p className="info" data-role="review-launch-summary">
        Private phone review:{" "}
        <span data-part="review-launch-revision">
          Revision r{target.revisionNumber}
        </span>
        {isCut && (
          <>
            {" "}
            · <span data-part="review-launch-cut">Cut {target.jobId}</span>
          </>
        )}
      </p>
      <pre
        id={inputId}
        ref={commandRef}
        className="outputs-text"
        data-role="review-launch-command"
        tabIndex={0}
        aria-label="Review launch command"
      >
        {command}
      </pre>
      <div className="outputs-actions">
        <button
          type="button"
          className="secondary"
          data-role="review-launch-copy"
          onClick={() => void copy()}
        >
          Copy launch command
        </button>
      </div>
      <p className="info" data-part="review-launch-hint">
        Run this command from the apps/web working directory with
        VEYRA_REVIEW_ORIGIN set to your private HTTPS origin. Copying never
        launches a server or sends data.
      </p>
      {visibleFeedback !== null && (
        <p
          className={
            visibleFeedback.kind === "error" ? "alert panel" : "info"
          }
          role={visibleFeedback.kind === "error" ? "alert" : "status"}
          data-role="review-launch-feedback"
          data-state={visibleFeedback.kind === "error" ? "error" : "copied"}
        >
          {visibleFeedback.text}
        </p>
      )}
    </section>
  );
}

/**
 * Static studio instructions for one private phone review session. Only the
 * review listener port is offered to the operator's tunnel; pairing happens in
 * the terminal and stopping the listener revokes access. The desktop studio is
 * never updated automatically by a phone decision.
 */
export function ReviewInstructions() {
  return (
    <section
      className="review-instructions"
      data-role="review-instructions"
      aria-label="Private phone review setup"
    >
      <h4>Private phone review setup</h4>
      <ul>
        <li>
          Map only the review listener port 8090 through your access-controlled
          private HTTPS tunnel; keep the studio and API on loopback.
        </li>
        <li>
          Run the launch command in a terminal, then type the single-use pairing
          code printed in that terminal into the phone pairing page.
        </li>
        <li>
          Press Ctrl+C in the terminal to stop the listener and revoke access; a
          session also ends on its own after 30 minutes.
        </li>
        <li>
          After a decision on the phone, refresh the studio to see the recorded
          outcome.
        </li>
      </ul>
    </section>
  );
}
