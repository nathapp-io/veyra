import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const helper = new URL("./suggestion-spy-bundle.mjs", import.meta.url).href;

// Isolate the cached bundle and mock only webpack, retaining real filesystem I/O.
const probe = `
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/dist/compiled/webpack/webpack.js") {
      return { url: "mock:webpack", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url !== "mock:webpack") return nextLoad(url, context);
    return { format: "module", shortCircuit: true, source: \`
      import { mkdirSync, writeFileSync } from "node:fs";
      import path from "node:path";
      export default { webpack(config, callback) {
        if (process.env.SPY_OUTCOME === "compile-error") return callback(new Error("compile failed"));
        if (process.env.SPY_OUTCOME === "stats-error") return callback(null, {
          hasErrors: () => true, toString: () => "stats failed",
        });
        if (process.env.SPY_OUTCOME !== "read-error") {
          mkdirSync(config.output.path, { recursive: true });
          writeFileSync(path.join(config.output.path, config.output.filename), "/* compiled spy */");
        }
        callback(null, { hasErrors: () => false });
      } };
    \` };
  },
});
const { startSuggestionSpy } = await import(${JSON.stringify(helper)});
const cleanup = [];
try {
  const start = () => startSuggestionSpy({ after: (fn) => cleanup.push(fn) });
  if (process.env.SPY_OUTCOME === "success") {
    const url = await start();
    assert.equal(await (await fetch(url + "/bundle.js")).text(), "/* compiled spy */");
  } else {
    const expected = {
      "compile-error": /compile failed/,
      "stats-error": /stats failed/,
      "read-error": /ENOENT/,
    }[process.env.SPY_OUTCOME];
    await assert.rejects(start, expected);
  }
} finally {
  for (const close of cleanup) close();
}
`;

for (const outcome of ["success", "compile-error", "stats-error", "read-error"]) {
  test(`spy bundle removes temporary files after ${outcome}`, async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "veyra-spy-cleanup-test-"));
    try {
      await run(process.execPath, ["--input-type=module", "--eval", probe], {
        env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir, SPY_OUTCOME: outcome },
      });
      assert.deepEqual(await readdir(dir), [], "loader, entry and output directories are removed");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}
