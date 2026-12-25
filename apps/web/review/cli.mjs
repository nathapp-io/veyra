// US-003 — launch the private review listener for one pinned target.
// Arguments and configuration are validated before anything binds, the target
// is checked before listening, and only this listener process holds the
// single-use pairing code and the host-only cookie secret.
import process from "node:process";
import { pathToFileURL } from "node:url";
import { randomBytes as nodeRandomBytes } from "node:crypto";

import {
  REVIEW_HOST,
  REVIEW_PORT,
  createReviewServer,
  listenOn,
  parseReviewOrigin,
  pickProjection,
} from "./server.mjs";
import {
  readTarget as defaultReadTarget,
  createReader,
  validateTarget,
} from "./target.mjs";
import {
  createSubmitter,
  submitDecision as defaultSubmitDecision,
} from "./decision.mjs";

/** The only operator configuration: the exact external HTTPS origin. */
export const ORIGIN_ENV = "VEYRA_REVIEW_ORIGIN";

const USAGE_MESSAGE =
  "Usage: bun run review --post <topicId> <revisionId> | --cut <topicId> <revisionId> <jobId>\n";
const ORIGIN_MESSAGE = `Set ${ORIGIN_ENV} to the exact external HTTPS review origin.\n`;
const TERMINAL_MESSAGE =
  "An interactive terminal is required to show the pairing code.\n";
const UNREADABLE_MESSAGE = "The review target could not be read.\n";
const INELIGIBLE_MESSAGE = "The review target is not eligible for a review session.\n";
const LISTENER_MESSAGE = "The review listener could not start.\n";

/** Parses the two accepted launcher forms and validates every UUID. */
export function parseArguments(argv) {
  if (!Array.isArray(argv)) return null;
  const [flag, ...rest] = argv;
  try {
    if (flag === "--post") {
      if (rest.length !== 2) return null;
      return validateTarget({
        kind: "Post",
        topicId: rest[0],
        revisionId: rest[1],
      });
    }
    if (flag === "--cut") {
      if (rest.length !== 3) return null;
      return validateTarget({
        kind: "Video",
        topicId: rest[0],
        revisionId: rest[1],
        jobId: rest[2],
      });
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * The production terminal: the pairing code is written once to the
 * controlling terminal and never to a redirected stream. Without a TTY the
 * launcher fails closed.
 */
export function createProcessTerminal() {
  return {
    isInteractive() {
      return process.stdout.isTTY === true;
    },
    writeSecret(text) {
      if (process.stdout.isTTY !== true) {
        throw new Error("No controlling terminal");
      }
      process.stdout.write(text);
    },
  };
}

function terminalIsInteractive(terminal) {
  if (!terminal || typeof terminal !== "object") return false;
  if (typeof terminal.isInteractive === "function") {
    try {
      return terminal.isInteractive() === true;
    } catch {
      return false;
    }
  }
  return terminal.isInteractive === true;
}

function writeTerminalSecret(terminal, text) {
  if (typeof terminal.writeSecret === "function") {
    terminal.writeSecret(text);
    return;
  }
  if (typeof terminal.write === "function") {
    terminal.write(text);
    return;
  }
  throw new Error("No terminal");
}

function defaultSetTimer(callback, delay) {
  const handle = setTimeout(callback, delay);
  return () => clearTimeout(handle);
}

function addSignal(signals, name, handler) {
  if (signals && typeof signals.on === "function") signals.on(name, handler);
}

function removeSignal(signals, name, handler) {
  if (!signals) return;
  if (typeof signals.off === "function") signals.off(name, handler);
  else if (typeof signals.removeListener === "function") {
    signals.removeListener(name, handler);
  }
}

/**
 * Runs the launcher once and resolves with its process exit code. Production
 * passes no options; tests inject the transport, clock, terminal, listen hook
 * and timer so nothing reserves port 8090 or waits thirty real minutes.
 */
export async function runReview(options = {}) {
  const argv = options.argv ?? process.argv.slice(2);
  const env = options.env ?? process.env;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const terminal = options.terminal ?? createProcessTerminal();
  const clock = options.clock ?? { now: () => Date.now() };
  const randomBytes = options.randomBytes ?? nodeRandomBytes;
  const signals = options.signals ?? process;
  const host = options.host ?? REVIEW_HOST;
  const port = options.port ?? REVIEW_PORT;
  const setTimer = options.setTimer ?? defaultSetTimer;
  const listen = options.listen ?? listenOn;
  const transport = options.transport;
  const readTarget =
    options.readTarget ??
    (transport
      ? createReader({ transport, timeoutMs: options.timeoutMs })
      : defaultReadTarget);
  const submitDecision =
    options.submitDecision ??
    (transport
      ? createSubmitter({ transport, timeoutMs: options.timeoutMs })
      : defaultSubmitDecision);

  const target = parseArguments(argv);
  if (!target) {
    stderr.write(USAGE_MESSAGE);
    return 2;
  }
  const origin = parseReviewOrigin(env?.[ORIGIN_ENV]);
  if (!origin) {
    stderr.write(ORIGIN_MESSAGE);
    return 2;
  }

  if (!terminalIsInteractive(terminal)) {
    stderr.write(TERMINAL_MESSAGE);
    return 1;
  }

  let initial;
  try {
    initial = await readTarget(target);
  } catch {
    stderr.write(UNREADABLE_MESSAGE);
    return 1;
  }
  const projection = pickProjection(target, initial);
  if (
    !projection ||
    projection.canDecide !== true ||
    projection.blockedBy !== null
  ) {
    stderr.write(INELIGIBLE_MESSAGE);
    return 1;
  }

  let instance;
  try {
    instance = createReviewServer({
      target,
      origin,
      clock,
      randomBytes,
      readTarget,
      submitDecision,
      startedAt: clock.now(),
    });
  } catch {
    stderr.write(LISTENER_MESSAGE);
    return 1;
  }
  const { server, state, close } = instance;

  try {
    await listen(server, port, host);
  } catch {
    try {
      await close();
    } catch {
      // Ignore shutdown failures while reporting the bind failure.
    }
    stderr.write(LISTENER_MESSAGE);
    return 1;
  }

  try {
    stdout.write(`Review ${origin} until ${state.expiresAtIso}\n`);
    writeTerminalSecret(terminal, `Pairing code: ${state.code}\n`);
  } catch {
    try {
      await close();
    } catch {
      // Ignore shutdown failures while reporting the terminal failure.
    }
    stderr.write(TERMINAL_MESSAGE);
    return 1;
  }

  return await new Promise((resolve) => {
    let finished = false;
    let cancelTimer = () => {};
    const finish = () => {
      if (finished) return;
      finished = true;
      try {
        cancelTimer();
      } catch {
        // Ignore a timer that already fired.
      }
      removeSignal(signals, "SIGINT", finish);
      removeSignal(signals, "SIGTERM", finish);
      Promise.resolve()
        .then(() => close())
        .catch(() => {})
        .then(() => resolve(0));
    };

    const remaining = state.expiresAt - clock.now();
    if (!(remaining > 0)) {
      finish();
      return;
    }
    try {
      cancelTimer = setTimer(finish, remaining);
    } catch {
      finish();
      return;
    }
    addSignal(signals, "SIGINT", finish);
    addSignal(signals, "SIGTERM", finish);
  });
}

const isMain =
  typeof process.argv[1] === "string" &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain) {
  runReview().then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      process.exitCode = 1;
    },
  );
}
