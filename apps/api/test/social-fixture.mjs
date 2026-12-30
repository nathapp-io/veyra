export function sample() {
  const at = "2026-12-29T00:00:00.000Z";
  const accounts = [
    "instagram",
    "instagram",
    "facebook",
    "x",
    "tiktok",
    "facebook",
  ].map((network, i) => ({
    id: "a" + i,
    network,
    name: "Channel" + i,
    brand: i === 5 ? "Second" : "First",
    paused: false,
    language: "English",
  }));
  const posts = ["queued", "sending", "uncertain", "published"].map(
    (state, i) => ({
      id: "p" + i,
      plan: "plan",
      title: "Spring",
      text: "Variant " + i,
      account: "a" + i,
      at,
      state: i === 3 ? "recorded" : "scheduled",
      metrics: i === 3 ? [{ hours: 24, views: 100, interactions: 10 }] : [],
      history: [{ at, action: "Created" }],
      dispatch: {
        state,
        generation: "private-generation",
        approval: "private-approval",
        identity: "101",
        media: "private-media",
        next: at,
        tries: 1,
        attempt: "private-attempt",
      },
      ...(i === 3 ? { url: "https://x.com/i/status/42", remoteId: "42" } : {}),
    }),
  );
  return {
    version: 1,
    brands: ["First", "Second"],
    accounts,
    posts,
    groups: [
      {
        brand: "First",
        name: "All five",
        ids: accounts.slice(0, 5).map((a) => a.id),
      },
    ],
    charges: [{ amount: 12, month: "2026-12" }],
    inbox: [
      {
        id: "t",
        kind: "comment",
        account: "a2",
        postId: "p2",
        text: "Hello",
        reply: "Hi",
        closed: false,
        delivery: {
          state: "unknown",
          at,
          text: "Hi",
          attempt: "private-attempt",
        },
      },
    ],
  };
}
