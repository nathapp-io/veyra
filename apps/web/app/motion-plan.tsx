import { useState } from "react";
import type {
  AiPair,
  MotionBeat,
  MotionPlan,
  MotionPlanRequest,
  PreviewBoardScene,
} from "@veyra/contracts";

const moves = {
  "Slow push":
    "One continuous two-second shot. The camera moves gently forward. The subject stays still. Preserve object shapes, positions, connections and lighting.",
  "Side slide":
    "The camera slides a short distance to the right at a steady speed. The subject, background objects, light and focus remain stable.",
  "Locked camera":
    "One locked shot. A light breeze moves only soft background details. Keep all foreground objects, edges, markings and lighting unchanged.",
};
const treatments = {
  motion: "Illustrative motion",
  still: "Keep the still",
  graphic: "Use a graphic",
  evidence: "Use real footage",
};
const clipSeconds = 49 / 24;

async function read(path: string, body?: MotionPlanRequest) {
  const response = await fetch("/api/ai/" + path, {
    cache: "no-store",
    ...(body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  if (!response.ok) throw Error();
  const result = await response.json();
  if (result.ret !== 0) throw Error();
  return result.data;
}

export function MotionPlanner({
  scene,
  beat,
  url,
  disabled,
  apply,
}: {
  scene: PreviewBoardScene;
  beat: MotionBeat;
  url: string;
  disabled: boolean;
  apply: (direction: string) => void;
}) {
  const [preview, setPreview] = useState(false);
  const [fraction, setFraction] = useState<number>();
  const [failed, setFailed] = useState(false);
  const [model, setModel] = useState<AiPair>();
  const [plan, setPlan] = useState<MotionPlan>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const gap = scene.seconds - clipSeconds;
  async function suggest() {
    if (busy || disabled) return;
    setBusy(true);
    setMessage("");
    try {
      if (!model) {
        const pair = (await read("options")).pairs[0];
        if (!pair)
          setMessage(
            "No AI model configured. Choose a camera move or write your own direction.",
          );
        else if (
          typeof pair.provider === "string" &&
          typeof pair.modelId === "string"
        )
          setModel(pair);
        else throw Error();
      } else {
        const result = await read("motion-plan", {
          provider: model.provider,
          modelId: model.modelId,
          beat,
          scene,
          confirmed: true,
        });
        if (
          !Object.hasOwn(treatments, result.treatment) ||
          typeof result.reason !== "string" ||
          typeof result.direction !== "string"
        )
          throw Error();
        setPlan(result);
      }
    } catch {
      setModel(undefined);
      setMessage("Planning unavailable. Your direction is unchanged.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="shot-plan">
      <strong>
        {beat} · {scene.seconds} s scene
      </strong>
      <p>{scene.line}</p>
      <p className="shot-timing">
        Wan generates 2.04 s of motion.{" "}
        {gap > 0
          ? `Plan another ${gap.toFixed(2)} s of visuals. Longer gaps transition to captions or a scene card. Check the final timing.`
          : "Check the final cut for trimmed movement."}
      </p>
      {!preview ? (
        <button
          type="button"
          className="secondary"
          onClick={() => setPreview(true)}
        >
          Preview input crop
        </button>
      ) : failed ? (
        <p role="alert">
          Image unavailable.{" "}
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setFraction(undefined);
              setFailed(false);
            }}
          >
            Retry crop
          </button>
        </p>
      ) : (
        <div>
          <div className="shot-images">
            <figure>
              <img
                src={url}
                alt="Assigned original"
                onError={() => setFailed(true)}
                onLoad={(e) => {
                  const ratio =
                    e.currentTarget.naturalWidth /
                    e.currentTarget.naturalHeight;
                  setFraction(Math.min(ratio / (480 / 832), 480 / 832 / ratio));
                }}
              />
              <figcaption>Original</figcaption>
            </figure>
            <figure>
              <img
                src={url}
                alt="Estimated centered Wan crop"
                onError={() => setFailed(true)}
              />
              <figcaption>480 × 832</figcaption>
            </figure>
          </div>
          <p role="status">
            {fraction === undefined
              ? "Loading image…"
              : `Center crop keeps about ${Math.round(fraction * 100)}% of the image. Check critical edges and connections before sending.`}
          </p>
        </div>
      )}
      <p>Choose a camera move to replace the direction.</p>
      <div className="outputs-actions">
        {Object.entries(moves).map(([name, text]) => (
          <button
            key={name}
            type="button"
            className="secondary"
            disabled={disabled}
            onClick={() => apply(text)}
          >
            {name}
          </button>
        ))}
      </div>
      {model && !plan && (
        <div>
          <p>
            Send this saved scene to {model.provider} / {model.modelId}? The
            image and file details stay local. Provider charges may apply.
          </p>
          <blockquote>
            {beat} · {scene.seconds} s<br />
            Line · {scene.line}
            <br />
            Caption · {scene.caption}
            <br />
            Note · {scene.note || "—"}
          </blockquote>
        </div>
      )}
      {!plan && (
        <button
          type="button"
          className="secondary"
          disabled={disabled || busy}
          onClick={() => void suggest()}
        >
          {busy
            ? "Checking…"
            : model
              ? "Send scene text for advice"
              : "Plan with AI"}
        </button>
      )}
      {message && <p role="status">{message}</p>}
      {plan && (
        <div role="status">
          <strong>{treatments[plan.treatment]}</strong>
          <p>{plan.reason}</p>
          {plan.treatment === "motion" && (
            <>
              <p>{plan.direction}</p>
              <button
                type="button"
                className="secondary"
                disabled={disabled}
                onClick={() => apply(plan.direction)}
              >
                Use suggested direction
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
