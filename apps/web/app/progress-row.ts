import type { StudioRunStatus, TopicProgress } from "@veyra/contracts";

const runStatuses: StudioRunStatus[] = [
  "queued",
  "running",
  "blocked",
  "stopped",
  "failed",
  "review",
  "approved",
];

/** One row of the shared progress read, or false for anything a page cannot trust. */
export function validProgress(row: TopicProgress): boolean {
  return (
    !!row &&
    typeof row.id === "string" &&
    typeof row.hasSource === "boolean" &&
    typeof row.verified === "boolean" &&
    (row.brief === null || Number.isSafeInteger(row.brief)) &&
    [row.Post, row.Video].every(
      (h) =>
        h === null ||
        (h &&
          Number.isSafeInteger(h.version) &&
          typeof h.needsReview === "boolean" &&
          (h.storyboard === undefined || typeof h.storyboard === "boolean") &&
          (h.previewReady === undefined ||
            typeof h.previewReady === "boolean") &&
          (h.cut === undefined ||
            (!!h.cut &&
              typeof h.cut.id === "string" &&
              [null, "Approved", "Changes requested"].includes(h.cut.status))) &&
          ["Draft", "Approved", "Changes requested", "In review"].includes(
            h.status,
          )),
    ) &&
    (row.openClaims === undefined ||
      (Number.isSafeInteger(row.openClaims) && row.openClaims > 0)) &&
    (row.run === undefined ||
      (row.run !== null &&
        typeof row.run === "object" &&
        typeof row.run.post === "boolean" &&
        typeof row.run.video === "boolean" &&
        [row.run.example, row.run.held, row.run.auto].every(
          (flag) => flag === undefined || flag === true,
        ) &&
        (row.run.mark === undefined || typeof row.run.mark === "string") &&
        runStatuses.includes(row.run.status)))
  );
}
