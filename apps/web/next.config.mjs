// Test-only: an isolated smoke process may redirect the loopback API port and
// build directory. Production keeps 127.0.0.1:8080 and the default .next.
const API = `http://127.0.0.1:${process.env.VEYRA_TEST_API_PORT ?? "8080"}`;

export default {
  devIndicators: false,
  ...(process.env.VEYRA_TEST_DIST_DIR
    ? { distDir: process.env.VEYRA_TEST_DIST_DIR }
    : {}),
  // A 10 MiB media import is about 14 MiB of base64 JSON; the API enforces its
  // own 16 MiB wire limit.
  experimental: { proxyClientMaxBodySize: "16mb" },
  async rewrites() {
    return [
      { source: "/api/social/upload", destination: `${API}/social/upload` },
      { source: "/api/social/video", destination: `${API}/social/video` },
      { source: "/api/social/media", destination: `${API}/social/media` },
      { source: "/api/social/health", destination: `${API}/social/health` },
      { source: "/api/social/dispatch", destination: `${API}/social/dispatch` },
      { source: "/api/social/sync", destination: `${API}/social/sync` },
      { source: "/api/social/grants", destination: `${API}/social/grants` },
      { source: "/api/social/ready", destination: `${API}/social/ready` },
      { source: "/api/social", destination: `${API}/social` },
      { source: "/api/social/versions/preview", destination: `${API}/social/versions/preview` },
      { source: "/api/social/versions", destination: `${API}/social/versions` },
      { source: "/api/social/suggest", destination: `${API}/social/suggest` },
      { source: "/api/topic-progress", destination: `${API}/topics/progress` },
      { source: "/api/brands", destination: `${API}/brands` },
      { source: "/api/brands/:id", destination: `${API}/brands/:id` },
      { source: "/api/brands/:id/automation", destination: `${API}/brands/:id/automation` },
      { source: "/api/brands/:id/automation/continue", destination: `${API}/brands/:id/automation/continue` },
      { source: "/api/automation", destination: `${API}/automation` },
      { source: "/api/automation/terms", destination: `${API}/automation/terms` },
      { source: "/api/social/reminders", destination: `${API}/social/reminders` },
      { source: "/api/reminders/waiting", destination: `${API}/reminders/waiting` },
      { source: "/api/notices", destination: `${API}/notices` },
      { source: "/api/notices/test", destination: `${API}/notices/test` },
      { source: "/api/topics", destination: `${API}/topics` },
      { source: "/api/ai/motion-plan", destination: `${API}/ai/motion-plan` },
      { source: "/api/ai/options", destination: `${API}/ai/options` },
      { source: "/api/studio/prepare", destination: `${API}/studio/prepare` },
      { source: "/api/studio/runs", destination: `${API}/studio/runs` },
      { source: "/api/ai/suggest", destination: `${API}/ai/suggest` },
      { source: "/api/ai/test", destination: `${API}/ai/test` },
      { source: "/api/ai/draft-post", destination: `${API}/ai/draft-post` },
      {
        source: "/api/topics/:id",
        destination: `${API}/topics/:id`,
      },
      ...[
        "automation",
        "reminders",
        "studio/prepare",
        "studio/runs",
        "studio/current",
        "studio/runs/:runId/actions",
        "studio/runs/:runId/evidence",
        "studio/runs/:runId/files/:file",
        "studio/runs/:runId/package",
        "research",
        "sources",
        "claims",
        "claims/:claimId",
        "brief",
        "media",
        "outputs/:kind/revisions",
        "outputs/:kind/decisions",
        "outputs/Video/revisions/:revisionId/media",
        "outputs/Video/revisions/:revisionId/render-job",
        // Narration drafting of one saved revision. The worker's
        // /api/narration-jobs routes are deliberately absent: only the
        // browser's creator routes are proxied.
        "outputs/Video/revisions/:revisionId/narration",
        "outputs/Video/revisions/:revisionId/narration/selection",
        "outputs/Video/revisions/:revisionId/narration/takes/:takeId/audio",
        // Private previews of one saved revision. The worker's
        // /api/preview-jobs routes are deliberately absent: only the browser's
        // creator routes are proxied.
        "outputs/Video/revisions/:revisionId/previews",
        "outputs/Video/revisions/:revisionId/previews/:jobId/review",
        "outputs/Video/revisions/:revisionId/previews/:jobId/video",
        "outputs/Video/revisions/:revisionId/previews/:jobId/captions",
        // Approved cut exports: the whole original MP4 or WebVTT attachment.
        "outputs/Video/revisions/:revisionId/previews/:jobId/export/video",
        "outputs/Video/revisions/:revisionId/previews/:jobId/export/captions",
        // Private motion attempts of one saved revision. The worker's
        // /api/motion-jobs routes are deliberately absent: only the browser's
        // creator routes are proxied.
        "outputs/Video/revisions/:revisionId/motion",
        "outputs/Video/revisions/:revisionId/motion/still/:assetId",
        "outputs/Video/revisions/:revisionId/motion/:jobId/source",
        "outputs/Video/revisions/:revisionId/motion/:jobId/clip",
        "outputs/Video/revisions/:revisionId/motion/:jobId/choice",
      ].map((path) => ({
        source: `/api/topics/:id/${path}`,
        destination: `${API}/topics/:id/${path}`,
      })),
    ];
  },
};
