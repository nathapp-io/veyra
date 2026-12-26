"use client";

import {
  captionTranscript,
  storyboardSceneName,
  storyboardTiming,
  type Storyboard,
} from "./storyboard";

export type SavedStoryboardProps = {
  storyboard: Storyboard;
};

/**
 * Read-only presentation of one saved Video storyboard revision: the
 * treatment it was saved with, its total runtime and every beat in order with
 * that beat's saved duration, spoken line, caption and delivery note. Only the
 * saved document's own text is shown, exactly as stored and without the
 * serialization prefix; nothing here reads or writes the live draft.
 */
export function SavedStoryboard({ storyboard }: SavedStoryboardProps) {
  const timing = storyboardTiming(storyboard);
  return (
    <div
      className="saved-storyboard"
      data-role="saved-storyboard"
      data-treatment={storyboard.style}
    >
      <p className="info saved-storyboard-meta" data-part="saved-treatment">
        Treatment: {storyboard.style}
      </p>
      {timing.total !== null && (
        <p className="info saved-storyboard-meta" data-part="saved-runtime">
          Total duration: {timing.total} seconds
        </p>
      )}
      <ol className="saved-storyboard-scenes" data-role="saved-storyboard-scenes">
        {storyboard.scenes.map((scene, index) => {
          const name = storyboardSceneName(index);
          const start = timing.starts[index] ?? null;
          return (
            <li
              key={name}
              className="saved-storyboard-scene"
              data-role="saved-scene"
              data-beat={name}
              data-seconds={scene.seconds}
            >
              <div className="saved-scene-heading">
                <h6 data-part="saved-scene-beat">{name}</h6>
                <span data-part="saved-scene-seconds">{scene.seconds}s</span>
                {start !== null && (
                  <span data-part="saved-scene-start">Starts at {start}s</span>
                )}
              </div>
              <p data-part="saved-scene-line">{scene.line}</p>
              <p data-part="saved-scene-caption">{captionTranscript(scene)}</p>
              <p
                data-part="saved-scene-note"
                data-empty={scene.note === "" ? "true" : undefined}
              >
                {scene.note}
              </p>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
