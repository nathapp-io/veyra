export default {
  devIndicators: false,
  async rewrites() {
    return [
      { source: "/api/topics", destination: "http://127.0.0.1:8080/topics" },
      { source: "/api/ai/options", destination: "http://127.0.0.1:8080/ai/options" },
      { source: "/api/ai/suggest", destination: "http://127.0.0.1:8080/ai/suggest" },
      { source: "/api/ai/test", destination: "http://127.0.0.1:8080/ai/test" },
      { source: "/api/ai/draft-post", destination: "http://127.0.0.1:8080/ai/draft-post" },
      {
        source: "/api/topics/:id",
        destination: "http://127.0.0.1:8080/topics/:id",
      },
      ...[
        "research",
        "sources",
        "claims",
        "claims/:claimId",
        "brief",
        "outputs/:kind/revisions",
        "outputs/:kind/decisions",
      ].map((path) => ({
        source: `/api/topics/:id/${path}`,
        destination: `http://127.0.0.1:8080/topics/:id/${path}`,
      })),
    ];
  },
};
