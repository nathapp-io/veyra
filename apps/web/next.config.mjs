export default {
  devIndicators: false,
  async rewrites() {
    return [
      { source: "/api/topics", destination: "http://127.0.0.1:8080/topics" },
    ];
  },
};
