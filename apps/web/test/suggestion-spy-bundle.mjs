/**
 * Builds and serves a test-only browser bundle of the real Studio in which
 * `./suggestion-panel` is intercepted at import, so the suite can observe the
 * props Studio and ResearchPanel pass to the shared component without
 * touching the shipped Next build.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const testRoot = fileURLToPath(new URL("./", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const studioEntry = path.join(testRoot, "../app/page.tsx");
const spyPanel = path.join(testRoot, "suggestion-spy-panel.tsx");
const swc = path.join(repoRoot, "node_modules/next/dist/build/swc/index.js");

const LOADER = `
const swc = require(${JSON.stringify(swc)});
const spyPanel = ${JSON.stringify(spyPanel)};

module.exports = function suggestionSpyLoader(source) {
  const callback = this.async();
  const rewritten = source.replace(/(["'])\\.\\/suggestion-panel\\1/g, JSON.stringify(spyPanel));
  swc
    .loadBindings()
    .then(() =>
      swc.transform(rewritten, {
        filename: this.resourcePath,
        isModule: true,
        module: { type: "es6" },
        jsc: {
          parser: { syntax: "typescript", tsx: true },
          target: "es2022",
          transform: { react: { runtime: "automatic" } },
        },
      }),
    )
    .then((output) => callback(null, output.code))
    .catch((error) => callback(error));
};
`;

const ENTRY = `import { createRoot } from "react-dom/client";
import Studio from ${JSON.stringify(studioEntry)};

const root = document.getElementById("root");
if (root) createRoot(root).render(<Studio />);
`;

let bundle;

/** The intercepted-import bundle, built once per test process. */
function spyBundle() {
  bundle ??= (async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "veyra-suggestion-spy-"));
    try {
      await writeFile(path.join(dir, "loader.cjs"), LOADER);
      await writeFile(path.join(dir, "entry.tsx"), ENTRY);
      const webpack = (await import("next/dist/compiled/webpack/webpack.js")).default.webpack;
      await new Promise((resolve, reject) => {
        webpack(
          {
            mode: "development",
            devtool: false,
            context: dir,
            entry: path.join(dir, "entry.tsx"),
            output: { path: path.join(dir, "out"), filename: "bundle.js" },
            resolve: {
              extensions: [".tsx", ".ts", ".js", ".jsx", ".mjs", ".json"],
              modules: [path.join(repoRoot, "node_modules"), "node_modules"],
            },
            resolveLoader: { modules: [path.join(repoRoot, "node_modules"), "node_modules"] },
            module: {
              rules: [
                {
                  test: /\.[jt]sx?$/,
                  exclude: /node_modules/,
                  use: [path.join(dir, "loader.cjs")],
                },
              ],
            },
          },
          (error, stats) => {
            if (error) return reject(error);
            if (stats.hasErrors()) return reject(new Error(stats.toString("errors-only")));
            resolve();
          },
        );
      });
      return await readFile(path.join(dir, "out/bundle.js"), "utf8");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  })();
  return bundle;
}

/** Serves the spy bundle as a single page on a loopback port. */
export async function startSuggestionSpy(t) {
  const source = await spyBundle();
  const server = createServer((request, response) => {
    if (request.url === "/bundle.js") {
      response.writeHead(200, { "Content-Type": "text/javascript" });
      response.end(source);
      return;
    }
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(
      '<!doctype html><html><body><div id="root"></div><script src="/bundle.js"></script></body></html>',
    );
  });
  t.after(() => server.close());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}
