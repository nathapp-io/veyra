export default {
  devIndicators: false,
  async rewrites() {
    return [
      { source: "/api/topics", destination: "http://127.0.0.1:8080/topics" },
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
      ].map((path) => ({
        source: `/api/topics/:id/${path}`,
        destination: `http://127.0.0.1:8080/topics/:id/${path}`,
      })),
    ];
  },
};
