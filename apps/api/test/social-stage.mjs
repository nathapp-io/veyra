// Synthetic staging only. Run with Node 24 after building the API.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";

const api = fileURLToPath(new URL("../", import.meta.url));
const web = resolve(api, "../web");
const modules = resolve(api, "../../node_modules");
const host = "127.0.0.1",
  apiPort = 51846,
  webPort = 51847,
  dbPort = 51845;
const container = "veyra-social-stage";
const name = "veyra_social_stage";
const command = process.argv[2];
assert.ok(
  ["start", "stop"].includes(command) && process.argv[3],
  "Use start or stop and a private staging directory.",
);
const dir = resolve(process.argv[3]);
assert.ok(
  dir !== resolve(api, "../..") && !dir.startsWith(resolve(api, "../..") + "/"),
  "Store staging secrets outside this checkout.",
);
process.umask(0o077);
mkdirSync(dir, { recursive: true, mode: 0o700 });
function secure(file, folder = false) {
  const s = lstatSync(file);
  assert.ok(
    (folder ? s.isDirectory() : s.isFile()) &&
      s.uid === process.getuid() &&
      !(s.mode & 0o077),
    "Private staging files required.",
  );
}
secure(dir, true);
function secret(key) {
  const file = join(dir, key);
  if (!existsSync(file))
    writeFileSync(file, randomBytes(32).toString("hex"), {
      mode: 0o600,
      flag: "wx",
    });
  secure(file);
  const value = readFileSync(file, "utf8");
  assert.ok(/^[a-f0-9]{64}$/.test(value));
  return value;
}
const dockerEnv = { PATH: process.env.PATH, HOME: process.env.HOME };
function docker(...args) {
  const r = spawnSync("docker", args, { env: dockerEnv, encoding: "utf8" });
  if (r.status !== 0)
    throw Error(
      "Docker " +
        args[0] +
        " failed. Check the local daemon, ports and cached postgres:17-alpine image.",
    );
  return r.stdout.trim();
}
const context = docker(
  "context",
  "inspect",
  "--format",
  "{{.Endpoints.docker.Host}}",
);
assert.ok(
  context.startsWith("unix://"),
  "Staging requires a local Docker socket.",
);
const marker = secret("instance");
const exists =
  docker(
    "ps",
    "-a",
    "--filter",
    "name=^/" + container + "$",
    "--format",
    "{{.Names}}",
  ) === container;
if (exists)
  assert.ok(
    docker(
      "inspect",
      "--format",
      '{{index .Config.Labels "veyra.stage"}}',
      container,
    ) === marker,
    "Container belongs to a different installation.",
  );
const running = join(dir, "running");
const stopRequest = join(dir, "stop-request");
if (command === "stop") {
  if (existsSync(running)) {
    secure(running);
    const id = readFileSync(running, "utf8");
    writeFileSync(stopRequest, id, { mode: 0o600 });
    for (let i = 0; i < 100 && existsSync(running); i++) await delay(100);
    assert.ok(
      !existsSync(running),
      "Stage did not acknowledge shutdown. Check the launcher before stopping PostgreSQL.",
    );
  }
  if (exists) docker("stop", container);
  process.exit(0);
}
const password = secret("postgres.key");
const owner = secret("owner.key");
if (!exists) {
  dockerEnv.POSTGRES_PASSWORD = password;
  docker(
    "run",
    "-d",
    "--pull",
    "never",
    "--name",
    container,
    "--label",
    "veyra.stage=" + marker,
    "-p",
    host + ":" + dbPort + ":5432",
    "-e",
    "POSTGRES_PASSWORD",
    "-e",
    "POSTGRES_DB=" + name,
    "postgres:17-alpine",
  );
  delete dockerEnv.POSTGRES_PASSWORD;
} else if (
  docker("inspect", "--format", "{{.State.Running}}", container) !== "true"
)
  docker("start", container);
assert.equal(docker("port", container, "5432/tcp"), host + ":" + dbPort);
for (let i = 0; ; i++) {
  try {
    docker(
      "exec",
      container,
      "pg_isready",
      "-h",
      host,
      "-U",
      "postgres",
      "-d",
      name,
    );
    break;
  } catch (e) {
    if (i >= 40) throw e;
    await delay(500);
  }
}
// Never inherit a developer database, provider, model, vault or delivery switch.
for (const key of Object.keys(process.env)) delete process.env[key];
process.chdir(dir);
const clean = {
  PATH: dockerEnv.PATH,
  HOME: dir,
  NEXT_TELEMETRY_DISABLED: "1",
  CHECKPOINT_DISABLE: "1",
  NODE_ENV: "production",
};
const url =
  "postgresql://postgres:" + password + "@" + host + ":" + dbPort + "/" + name;
Object.assign(process.env, clean, {
  VEYRA_DATABASE_URL: url,
  VEYRA_SOCIAL_OWNER_KEY: owner,
});
const migration = spawnSync(
  process.execPath,
  [join(modules, "prisma/build/index.js"), "migrate", "deploy"],
  { cwd: api },
);
assert.ok(migration.status === 0, "Staging migration failed.");
const { createApp } = await import("../dist/app-wiring.js");
const app = await createApp();
const next = join(modules, "next/dist/bin/next");
const env = {
  ...clean,
  NEXT_PUBLIC_VEYRA_OFFLINE_STAGE: "1",
  VEYRA_TEST_API_PORT: String(apiPort),
};
const project = mkdtempSync(join(web, ".social-stage-"));
let child,
  timer,
  started = false;
try {
  await app.listen(apiPort, host);
  const base = "http://" + host + ":" + apiPort + "/social";
  async function board(body) {
    const response = await fetch(base, {
      method: body ? "POST" : "GET",
      redirect: "error",
      headers: {
        Authorization: "Bearer " + owner,
        "Content-Type": "application/json",
      },
      body: body && JSON.stringify(body),
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.ret, 0);
    assert.ok(result.data.durable && !result.data.live && !result.data.model);
    return result.data;
  }
  let b = await board();
  async function change(change) {
    b = await board({ version: b.version, change });
  }
  if (b.version === 0) {
    for (const brand of ["Sample Garden", "Sample Kitchen"])
      await change({ op: "brand", name: brand });
    for (const [i, network] of [
      "instagram",
      "instagram",
      "facebook",
      "facebook",
      "x",
      "x",
      "tiktok",
      "tiktok",
    ].entries()) {
      await change({
        op: "account",
        network,
        name: "sample-" + network + "-" + ((i % 2) + 1),
        brand: b.brands[0],
        language: i % 2 ? "Malay" : "English",
      });
    }
    await change({
      op: "account",
      network: "instagram",
      name: "sample-kitchen",
      brand: b.brands[1],
      language: "English",
    });
    for (const [i, title] of [
      "Watering herbs",
      "Growing mint",
      "Saving seeds",
    ].entries()) {
      await change({
        op: "plan",
        title,
        schedule: false,
        variants: b.accounts
          .filter((a) => a.brand === "Sample Garden")
          .map((a) => ({
            account: a.id,
            text: title + " · " + a.name,
            at: new Date(Date.now() + (i + 1) * 86400000).toISOString(),
          })),
      });
    }
  }
  // Include a reproducible review exercise without sending any provider request.
  const kitchen = b.accounts.find(
    (a) => a.name === "sample-kitchen" && a.brand === "Sample Kitchen",
  );
  if (kitchen && !b.posts.some((p) => p.account === kitchen.id)) {
    for (const [index, day] of [7, 9, 11, 14, 16, 18].entries()) {
      const title = "Synthetic kitchen clip " + (index + 1);
      await change({
        op: "import",
        account: kitchen.id,
        title,
        text: title,
        url: "https://instagram.com/p/veyra_synthetic_stage_" + index,
        at: new Date(Date.UTC(2026, 11, day, 2)).toISOString(),
      });
      const post = b.posts.find(
        (p) => p.account === kitchen.id && p.title === title,
      );
      await change({
        op: "measure",
        id: post.id,
        measurement: {
          hours: 24,
          views: 100,
          interactions: index < 3 ? 10 : 15,
          details: {
            format: "Video",
            hook: "Statement",
            promotion: "Organic",
            definition: "All interactions",
            costSen: 300,
            completionPercent: index < 3 ? 65 : 55,
          },
        },
      });
    }
  }
  for (const file of [
    "app",
    "proxy.ts",
    "next.config.mjs",
    "package.json",
    "tsconfig.json",
  ])
    cpSync(join(web, file), join(project, file), { recursive: true });
  const build = spawnSync(process.execPath, [next, "build", "--webpack"], {
    cwd: project,
    env,
    stdio: "inherit",
  });
  assert.equal(build.status, 0);
  child = spawn(
    process.execPath,
    [next, "start", "--hostname", host, "--port", String(webPort)],
    { cwd: project, env, stdio: "inherit" },
  );
  let stopping = false;
  const stop = () => {
    if (!stopping) stopping = child.kill("SIGTERM");
  };
  const runId = randomBytes(16).toString("hex");
  writeFileSync(running, runId, { mode: 0o600 });
  started = true;
  timer = setInterval(() => {
    if (existsSync(stopRequest) && readFileSync(stopRequest, "utf8") === runId)
      stop();
  }, 250);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  console.log(
    "Synthetic staging at http://" +
      host +
      ":" +
      webPort +
      "/social · owner.key in the private staging directory",
  );
  const [code, signal] = await once(child, "exit");
  // Next may return a nonzero exit code when it handles SIGTERM itself.
  if (!stopping && (code !== 0 || signal)) process.exitCode = 1;
} finally {
  clearInterval(timer);
  await app.close();
  if (started) rmSync(running, { force: true });
  rmSync(project, { recursive: true, force: true });
}
