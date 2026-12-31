"use client";

import { useState, type ReactNode } from "react";
import type { Style } from "@veyra/contracts";
import {
  STORYBOARD_SCENE_NAMES,
  STORYBOARD_STYLES,
  storyboardIssues,
  storyboardSceneName,
  storyboardTiming,
  validSceneSeconds,
  type Storyboard,
  type StoryboardIssueField,
  type StoryboardScene,
} from "./storyboard";
import { StoryboardPreview } from "./storyboard-preview";

export type StoryboardEditorProps = {
  storyboard: Storyboard;
  disabled?: boolean;
  onChange: (next: Storyboard) => void;
  /** Shown instead of the corrections while the scenes are untouched. */
  pristine?: ReactNode;
};

/**
 * Seconds as typed into a number input. A cleared field is NaN rather than
 * zero, so an unfinished entry stays visibly empty in the draft while the
 * checks can still name the beat.
 */
function parseSeconds(raw: string): number {
  const trimmed = raw.trim();
  return trimmed === "" ? Number.NaN : Number(trimmed);
}

/** What the seconds input shows: an unfinished entry renders as empty. */
function secondsField(seconds: number): string {
  return Number.isFinite(seconds) ? String(seconds) : "";
}

/**
 * Edit the five beats of a Video storyboard draft: the treatment, each beat's
 * seconds, spoken line, caption and delivery note, the cumulative timing
 * derived from the durations, the narration in beat order and every correction
 * the draft still needs before it could be saved. The adjacent 9:16 preview
 * follows the selected beat and treatment. Nothing here writes a revision.
 */
export function StoryboardEditor({
  storyboard,
  disabled = false,
  onChange,
  pristine,
}: StoryboardEditorProps) {
  const [selected, setSelected] = useState(0);
  const sceneName = storyboardSceneName(selected);
  const scene = storyboard.scenes[selected];
  const timing = storyboardTiming(storyboard);
  const issues = pristine ? [] : storyboardIssues(storyboard);

  /** Whether the draft still needs a correction on the selected beat. */
  function flagged(field: StoryboardIssueField): boolean {
    return issues.some(
      (issue) => issue.scene === selected && issue.field === field,
    );
  }

  function editScene(patch: Partial<StoryboardScene>) {
    onChange({
      ...storyboard,
      scenes: storyboard.scenes.map((current, index) =>
        index === selected ? { ...current, ...patch } : current,
      ),
    });
  }

  /** Switching treatments changes only the draft's style. */
  function editStyle(style: Style) {
    onChange({ ...storyboard, style });
  }

  return (
    <div className="storyboard-workspace" data-role="storyboard-workspace">
      <div
        className="storyboard-editor"
        role="group"
        data-role="storyboard-editor"
        aria-label="Video storyboard"
      >
        {pristine && (
          <div className="storyboard-hint" data-role="storyboard-hint">
            {pristine}
          </div>
        )}
        <div className="field">
          <label htmlFor="storyboard-treatment">Treatment</label>
          <select
            id="storyboard-treatment"
            data-role="storyboard-treatment"
            value={storyboard.style}
            disabled={disabled}
            onChange={(event) => editStyle(event.target.value as Style)}
          >
            {STORYBOARD_STYLES.map((style) => (
              <option key={style} value={style}>
                {style}
              </option>
            ))}
          </select>
        </div>
        <div
          className="tabs"
          role="group"
          aria-label="Storyboard scenes"
          data-role="storyboard-scenes"
        >
          {STORYBOARD_SCENE_NAMES.map((name, index) => (
            <button
              key={name}
              type="button"
              className={index === selected ? "selected" : undefined}
              aria-pressed={index === selected}
              data-role="storyboard-scene-tab"
              data-scene={name}
              disabled={disabled}
              onClick={() => setSelected(index)}
            >
              {name}
            </button>
          ))}
        </div>
        <fieldset
          className="storyboard-scene"
          data-role="storyboard-scene"
          data-scene={sceneName}
          disabled={disabled}
        >
          <legend>{sceneName}</legend>
          <div className="field">
            <label htmlFor="storyboard-seconds">Seconds</label>
            <input
              id="storyboard-seconds"
              data-role="scene-seconds"
              type="number"
              min={1}
              max={90}
              step={1}
              value={secondsField(scene.seconds)}
              aria-invalid={flagged("seconds")}
              onChange={(event) =>
                editScene({ seconds: parseSeconds(event.target.value) })
              }
            />
          </div>
          <div className="field">
            <label htmlFor="storyboard-line">Spoken line</label>
            <textarea
              id="storyboard-line"
              data-role="scene-line"
              rows={3}
              value={scene.line}
              aria-invalid={flagged("line")}
              onChange={(event) => editScene({ line: event.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="storyboard-caption">Caption</label>
            <small>
              For timed captions, start each line with seconds from the start of
              this scene. Use [0.00] for the first line, then [2.50] for a
              change at 2.5 seconds.
            </small>
            <textarea
              id="storyboard-caption"
              data-role="scene-caption"
              rows={2}
              value={scene.caption}
              aria-invalid={flagged("caption")}
              onChange={(event) => editScene({ caption: event.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="storyboard-note">Delivery note</label>
            <textarea
              id="storyboard-note"
              data-role="scene-note"
              rows={2}
              value={scene.note}
              aria-invalid={flagged("note")}
              onChange={(event) => editScene({ note: event.target.value })}
            />
          </div>
        </fieldset>
        {issues.length > 0 && (
          <div
            className="alert panel"
            role="alert"
            data-role="storyboard-issues"
          >
            <p>Fix these before saving:</p>
            <ul>
              {issues.map((issue) => (
                <li
                  key={`${issue.field}:${issue.scene ?? "document"}`}
                  data-role="storyboard-issue"
                  data-field={issue.field}
                  data-beat={
                    issue.scene === null ? "" : storyboardSceneName(issue.scene)
                  }
                >
                  {issue.message}
                </li>
              ))}
            </ul>
          </div>
        )}
        <section
          className="storyboard-timing"
          data-role="storyboard-timing"
          aria-label="Scene timing"
        >
          <h4>Timing</h4>
          <ol>
            {storyboard.scenes.map((item, index) => {
              const name = storyboardSceneName(index);
              const start = timing.starts[index] ?? null;
              const counted = validSceneSeconds(item.seconds);
              return (
                <li
                  key={name}
                  data-role="timing-beat"
                  data-beat={name}
                  data-start={start === null ? "" : start}
                  data-seconds={counted ? item.seconds : ""}
                >
                  <span data-part="timing-beat">{name}</span>{" "}
                  <span data-part="timing-start">
                    {start === null
                      ? "Start after the checked seconds"
                      : `Starts at ${start}s`}
                  </span>{" "}
                  <span data-part="timing-duration">
                    {counted ? `${item.seconds}s` : "Needs checking"}
                  </span>
                </li>
              );
            })}
          </ol>
          {timing.total === null ? (
            <p className="info" data-role="storyboard-timing-incomplete">
              Total duration needs valid seconds on every beat.
            </p>
          ) : (
            <p data-role="storyboard-total" data-seconds={timing.total}>
              Total duration: {timing.total} seconds
            </p>
          )}
        </section>
        <section
          className="storyboard-narration"
          data-role="storyboard-narration"
          aria-label="Narration"
        >
          <h4>Narration</h4>
          <ol>
            {storyboard.scenes.map((item, index) => (
              <li
                key={storyboardSceneName(index)}
                data-role="narration-line"
                data-beat={storyboardSceneName(index)}
              >
                {item.line}
              </li>
            ))}
          </ol>
          <p className="info">The last line is the spoken ending.</p>
        </section>
      </div>
      <StoryboardPreview storyboard={storyboard} sceneIndex={selected} />
    </div>
  );
}
