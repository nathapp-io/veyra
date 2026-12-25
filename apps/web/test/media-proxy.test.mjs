import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/** One request that names its own Host, which fetch does not allow. */
function statusFor(port, path, host) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { host: "127.0.0.1", port, path, headers: { host } },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode));
      },
    );
    request.on("error", reject);
    request.end();
  });
}

test("AC-13: a built Next proxy forwards an approved 10 MiB PNG to a real API", { timeout: 290000 }, async (t) => {
  const webRoot = fileURLToPath(new URL("../", import.meta.url));
  const apiDist = fileURLToPath(
    new URL("../../api/dist/app-wiring.js", import.meta.url),
  );
  const nextBin = fileURLToPath(
    new URL("../../../node_modules/next/dist/bin/next", import.meta.url),
  );
  const apiPort = await freePort();
  const webPort = await freePort();
  // Next writes next-env.d.ts and can update tsconfig in its project root.
  // Build a private copy rather than changing the working studio's types.
  const project = mkdtempSync(join(webRoot, ".next-media-smoke-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  for (const entry of ["app", "proxy.ts", "next.config.mjs", "package.json", "tsconfig.json"]) {
    cpSync(join(webRoot, entry), join(project, entry), { recursive: true });
  }
  const env = {
    ...process.env,
    VEYRA_TEST_API_PORT: String(apiPort),
  };
  delete env.VEYRA_DATABASE_URL;
  delete env.VEYRA_TEST_DIST_DIR;
  // Turbo already builds this prerequisite. Never run Nest's deleteOutDir
  // over a build shared with concurrent API tests in the root workflow.
  if (!existsSync(apiDist)) {
    const apiBuild = spawnSync("bun", ["run", "build"], {
      cwd: new URL("../../api/", import.meta.url), env, encoding: "utf8",
    });
    assert.equal(apiBuild.status, 0, apiBuild.stdout + apiBuild.stderr);
  }
  const build = spawnSync(process.execPath, [nextBin, "build", "--webpack"], {
    cwd: project,
    env,
    encoding: "utf8",
  });
  assert.equal(build.status, 0, build.stdout + build.stderr);
  const originalUrl = process.env.VEYRA_DATABASE_URL;
  t.after(() => {
    if (originalUrl === undefined) delete process.env.VEYRA_DATABASE_URL;
    else process.env.VEYRA_DATABASE_URL = originalUrl;
  });
  // ConfigModule.forRoot loads .env during import. Select memory only after
  // that has happened and immediately before AppModule.register runs.
  const { createApp } = await import(apiDist);
  delete process.env.VEYRA_DATABASE_URL;
  const app = await createApp();
  await app.start(apiPort, "127.0.0.1");
  t.after(() => app.close());
  const web = spawn(
    process.execPath,
    [nextBin, "start", "--hostname", "127.0.0.1", "--port", String(webPort)],
    { cwd: project, env, stdio: "ignore" },
  );
  t.after(() => web.kill());
  const base = `http://127.0.0.1:${webPort}`;
  for (let i = 0; i < 300; i += 1) {
    try {
      if ((await fetch(base)).ok) break;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const created = await fetch(`${base}/api/topics`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: "Smoke media",
      format: "Video",
      style: "Color",
    }),
  });
  assert.equal(created.status, 201);
  const topicId = (await created.json()).data.id;
  const bytes = Buffer.alloc(10 * 1024 * 1024);
  bytes.write("89504e470d0a1a0a", "hex");
  const response = await fetch(`${base}/api/topics/${topicId}/media`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "big.png",
      mime: "image/png",
      base64: bytes.toString("base64"),
      approved: true,
      rights: "Original work",
    }),
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.ret, 0);
  assert.equal(body.data.size, 10 * 1024 * 1024);

  // A name that is not this machine reaches neither a page nor the API behind
  // the studio's own rewrites, while both loopback names keep working.
  for (const path of ["/", "/api/topics", "/icon.svg"]) {
    assert.equal(await statusFor(webPort, path, "attacker.example"), 403, path);
    assert.equal(await statusFor(webPort, path, `127.0.0.1:${webPort}`), 200, path);
    assert.equal(await statusFor(webPort, path, `localhost:${webPort}`), 200, path);
  }
});
