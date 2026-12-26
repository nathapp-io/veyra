"use client";

import {
  captionTranscript,
  storyboardSceneName,
  validSceneSeconds,
  type Storyboard,
} from "./storyboard";

export type StoryboardPreviewProps = {
  storyboard: Storyboard;
  /** Index of the beat the creator has selected in the editor. */
  sceneIndex: number;
};

/**
 * A 9:16 still preview of the selected storyboard beat. Color sets the
 * caption on a highlighted comparison card, Simple leads with the beat
 * heading and one caption, and Documentary reserves a labeled slot for
 * footage. Only the creator's own text appears; no measurement or evidence
 * is invented, and the treatment never writes a revision.
 */
export function StoryboardPreview({
  storyboard,
  sceneIndex,
}: StoryboardPreviewProps) {
  const scene = storyboard.scenes[sceneIndex];
  const beat = storyboardSceneName(sceneIndex);
  const style = storyboard.style;
  const caption = scene ? captionTranscript(scene) : "";
  const hasCaption = caption.trim().length > 0;
  const seconds = scene?.seconds;
  const counted = validSceneSeconds(seconds);

  const captionText = (
    <>
      <p
        className="storyboard-caption"
        data-role="preview-caption"
        data-empty={hasCaption ? undefined : "true"}
      >
        {caption}
      </p>
      {!hasCaption && (
        <p className="info" data-role="preview-caption-prompt">
          Add a caption
        </p>
      )}
    </>
  );

  return (
    <figure
      className="storyboard-preview"
      data-role="storyboard-preview"
      data-treatment={style}
      data-scene={beat}
      aria-label={`${beat} scene preview`}
    >
      <div
        className="storyboard-frame"
        data-role="preview-frame"
        data-treatment={style}
      >
        {style === "Color" && (
          <>
            <p className="storyboard-beat" data-role="preview-step">
              {beat}
            </p>
            <div
              className="storyboard-comparison"
              data-role="preview-comparison"
            >
              <span
                className="storyboard-comparison-label"
                data-part="preview-comparison-label"
              >
                Comparison
              </span>
              {captionText}
            </div>
          </>
        )}
        {style === "Simple" && (
          <>
            <h4 className="storyboard-heading" data-role="preview-step">
              {beat}
            </h4>
            {captionText}
          </>
        )}
        {style === "Documentary" && (
          <>
            <p className="storyboard-beat" data-role="preview-step">
              {beat}
            </p>
            <div className="storyboard-footage" data-role="preview-footage">
              <p className="storyboard-footage-label">Footage placeholder</p>
              <p className="info">Reserved for footage. No footage attached.</p>
            </div>
            {captionText}
          </>
        )}
        <p
          className="storyboard-duration"
          data-role="preview-duration"
          data-seconds={counted ? seconds : ""}
        >
          {counted ? `${seconds}s` : "Check the duration"}
        </p>
      </div>
      <figcaption className="info" data-role="preview-note">
        9:16 still preview · {beat} · {style}
      </figcaption>
    </figure>
  );
}
