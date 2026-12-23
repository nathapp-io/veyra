"use client";

import { useState } from "react";
import {
  STORYBOARD_SCENE_NAMES,
  STORYBOARD_STYLES,
  type Storyboard,
  type StoryboardScene,
} from "./storyboard";

export type StoryboardEditorProps = {
  storyboard: Storyboard;
  disabled?: boolean;
  onChange: (next: Storyboard) => void;
};

/**
 * Edit the five beats of a Video storyboard draft. The treatment and each
 * beat's seconds are read-only until US-004 and US-003 wire their controls;
 * lines, captions and delivery notes stay editable and are held in the draft,
 * so a beat switch never drops an edit. Nothing here writes a revision.
 */
export function StoryboardEditor({
  storyboard,
  disabled = false,
  onChange,
}: StoryboardEditorProps) {
  const [selected, setSelected] = useState(0);
  const sceneName = STORYBOARD_SCENE_NAMES[selected];
  const scene = storyboard.scenes[selected];

  function editScene(patch: Partial<StoryboardScene>) {
    onChange({
      ...storyboard,
      scenes: storyboard.scenes.map((current, index) =>
        index === selected ? { ...current, ...patch } : current,
      ),
    });
  }

  return (
    <div
      className="storyboard-editor"
      role="group"
      data-role="storyboard-editor"
      aria-label="Video storyboard"
    >
      <div className="field">
        <label htmlFor="storyboard-treatment">Treatment</label>
        <select
          id="storyboard-treatment"
          data-role="storyboard-treatment"
          value={storyboard.style}
          disabled
          onChange={() => {}}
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
            value={scene.seconds}
            disabled
            onChange={() => {}}
          />
        </div>
        <div className="field">
          <label htmlFor="storyboard-line">Spoken line</label>
          <textarea
            id="storyboard-line"
            data-role="scene-line"
            rows={3}
            value={scene.line}
            onChange={(event) => editScene({ line: event.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="storyboard-caption">Caption</label>
          <input
            id="storyboard-caption"
            data-role="scene-caption"
            type="text"
            value={scene.caption}
            onChange={(event) => editScene({ caption: event.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="storyboard-note">Delivery note</label>
          <input
            id="storyboard-note"
            data-role="scene-note"
            type="text"
            value={scene.note}
            onChange={(event) => editScene({ note: event.target.value })}
          />
        </div>
      </fieldset>
    </div>
  );
}
