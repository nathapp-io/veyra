import { limit, recover } from "../social/archive";
import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { link, lstat, open, unlink, type FileHandle } from "node:fs/promises";
import {
  request as httpRequest,
  type IncomingMessage,
  type RequestOptions,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { summarizeBackup, type BackupSummary } from "./backup-archive";
import { BackupInvalidError } from "./backup-records";

/** The loopback API origin the command talks to when none is configured. */
export const DEFAULT_API_ORIGIN = "http://127.0.0.1:8080";

/** The one media type of a Veyra backup archive. */
const BACKUP_MEDIA_TYPE = "application/vnd.veyra.backup";

const USAGE_MESSAGE = "Usage: bun run backup create|verify|restore <file>";

/** The one line each failure answers with: never content, never a driver. */
const MESSAGE_EXISTS = "File already exists";
const MESSAGE_NOT_READABLE = "File could not be read";
const MESSAGE_NOT_WRITTEN = "File could not be written";
const MESSAGE_NOT_EMPTY = "Installation is not empty";
const MESSAGE_REQUEST_FAILED = "Backup request failed";
/**
 * The unreachable line names the default loopback API, not whatever origin a
 * caller configured, so the operator always reads the same fixed sentence.
 */
const MESSAGE_UNREACHABLE = `API is not reachable on ${
  new URL(DEFAULT_API_ORIGIN).host
}`;

/** A failure the command reports as one of its fixed lines. */
class FixedMessage extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FixedMessage";
  }
}

/** One output stream the command writes a line into. */
export interface CliStream {
  write(text: string): unknown;
}

/** Where the command talks and where its two lines go. */
export interface CliOptions {
  origin?: string;
  stdout?: CliStream;
  stderr?: CliStream;
}

/** One accepted invocation: a subcommand and the file it acts on. */
interface Command {
  name: "create" | "verify" | "restore";
  path: string;
}

/**
 * Runs the command once and resolves its process exit code: 0 for a finished
 * action, 2 for an argument the usage line refuses, 1 for every failure. Each
 * failure prints one fixed line to stderr and never archive or store content.
 */
export async function run(
  args: readonly string[],
  options: CliOptions = {},
): Promise<number> {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const origin = options.origin ?? DEFAULT_API_ORIGIN;

  if (
    args.length === 3 && args[0] === "social" && args[2] &&
    ["create", "verify", "restore"].includes(args[1])
  ) {
    try {
      return await socialBackup(args[1], args[2], origin, stdout);
    } catch (error) {
      stderr.write(failureLine(error) + "\n");
      return 1;
    }
  }
  const command = parseCommand(args);
  if (command === null) {
    stderr.write(`${USAGE_MESSAGE}\n`);
    return 2;
  }
  try {
    if (command.name === "verify") return await verifyBackup(command.path, stdout);
    if (command.name === "restore") {
      return await restoreBackup(command.path, origin, stdout);
    }
    return await createBackup(command.path, origin, stdout);
  } catch (error) {
    stderr.write(`${failureLine(error)}\n`);
    return 1;
  }
}

/** Accepts exactly a known subcommand and one non-empty path. */
function parseCommand(args: readonly string[]): Command | null {
  if (!Array.isArray(args) || args.length !== 2) return null;
  const [name, path] = args;
  if (name !== "create" && name !== "verify" && name !== "restore") return null;
  if (typeof path !== "string" || path.length === 0) return null;
  return { name, path };
}

/**
 * Reads one archive file offline, touching neither a socket nor the file it
 * came from, and prints the summary its header and trailer carry.
 */
async function verifyBackup(path: string, stdout: CliStream): Promise<number> {
  const handle = await openReadable(path);
  let summary: BackupSummary;
  try {
    summary = await summarizeBackup(handle.createReadStream({ autoClose: false }));
  } finally {
    await handle.close().catch(() => undefined);
  }
  stdout.write(
    `Backup is valid (${summary.records} records, ${summary.counts.topic} topics, ` +
      `created ${summary.createdAt})\n`,
  );
  return 0;
}

/**
 * Restores one archive file into the API: the whole file is validated offline
 * first, so a file that fails any archive check never reaches the network,
 * and only then is the archive streamed to POST /restore. On a created
 * restore the counts the validation read are printed.
 */
async function restoreBackup(
  path: string,
  origin: string,
  stdout: CliStream,
): Promise<number> {
  const size = await archivableSize(path);
  const summary = await summarizeBackup(createReadStream(path));
  const status = await uploadArchive(origin, createReadStream(path), size);
  if (status !== 201) throw statusFailure(status);
  stdout.write(
    `Restored ${summary.records} records, ${summary.counts.topic} topics\n`,
  );
  return 0;
}

/** The byte size of one readable regular file, or the unreadable line. */
async function archivableSize(path: string): Promise<number> {
  const handle = await openReadable(path);
  try {
    return (await handle.stat()).size;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** Opens one regular file for reading, or reports it as unreadable. */
async function openReadable(path: string): Promise<FileHandle> {
  let handle: FileHandle;
  try {
    handle = await open(path, "r");
  } catch {
    throw new FixedMessage(MESSAGE_NOT_READABLE);
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("not a regular file");
    return handle;
  } catch {
    await handle.close().catch(() => undefined);
    throw new FixedMessage(MESSAGE_NOT_READABLE);
  }
}

/** The one fixed line a failure prints, whatever went wrong. */
function failureLine(error: unknown): string {
  if (error instanceof FixedMessage) return error.message;
  if (error instanceof BackupInvalidError) return error.message;
  return MESSAGE_REQUEST_FAILED;
}

/**
 * Downloads one archive into a sibling `.partial` file of the requested path
 * and links it onto that path only once the whole archive, trailer included,
 * has arrived and validated, so the requested path never holds half a backup
 * and never replaces something that appeared while the archive was on its way.
 * A path that already holds something is refused before the API is asked, and
 * a failure at any point removes the partial file again.
 */
async function createBackup(
  path: string,
  origin: string,
  stdout: CliStream,
): Promise<number> {
  if (await pathExists(path)) throw new FixedMessage(MESSAGE_EXISTS);
  const { partial, handle, leftover } = await openPartial(path);
  let closed = false;
  try {
    const summary = await download(origin, handle);
    await closeFile(handle);
    closed = true;
    await finalize(partial, path, leftover);
    stdout.write(
      `Backup written to ${path} (${summary.records} records, ${summary.counts.topic} topics)\n`,
    );
    return 0;
  } catch (error) {
    if (!closed) await handle.close().catch(() => undefined);
    await unlink(partial).catch(() => undefined);
    throw error;
  }
}

/** Whether the requested path already holds anything at all. */
async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw new FixedMessage(MESSAGE_NOT_WRITTEN);
  }
}

/** Whether a file system error only says the path is not there. */
function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** Whether a file system error says another party holds that name. */
function isTaken(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "EEXIST";
}

/** One partial file this run alone holds, with the handle it writes through. */
interface PartialFile {
  partial: string;
  handle: FileHandle;
  /**
   * The plain `<path>.partial` this run found taken and therefore did not
   * write through, to clear once the archive is safely on its way to the
   * requested path. Null when this run itself holds the plain name.
   */
  leftover: string | null;
}

/** How many private partial names this run tries before giving up. */
const PARTIAL_NAME_ATTEMPTS = 8;

/**
 * Claims a partial file for this run alone. The plain sibling name is tried
 * first; when it is already taken, by a leftover of an interrupted run or by
 * another create in flight, this run writes through a name of its own rather
 * than truncating a file somebody else may still be writing. The taken plain
 * name is remembered so the finished create can clear it.
 */
async function openPartial(target: string): Promise<PartialFile> {
  const plain = `${target}.partial`;
  const preferred = await claimPartial(plain);
  if (preferred !== null) return { partial: plain, handle: preferred, leftover: null };
  for (let attempt = 0; attempt < PARTIAL_NAME_ATTEMPTS; attempt += 1) {
    const unique = `${target}.${randomBytes(8).toString("hex")}.partial`;
    const claimed = await claimPartial(unique);
    if (claimed !== null) return { partial: unique, handle: claimed, leftover: plain };
  }
  throw new FixedMessage(MESSAGE_NOT_WRITTEN);
}

/** Creates one partial file exclusively, or answers null when its name is held. */
async function claimPartial(partial: string): Promise<FileHandle | null> {
  let handle: FileHandle;
  try {
    // Exclusive creation: a file another run holds is never truncated.
    handle = await open(partial, "wx", 0o600);
  } catch (error) {
    if (isTaken(error)) return null;
    throw new FixedMessage(MESSAGE_NOT_WRITTEN);
  }
  try {
    // The process umask can only narrow the mode, so the owner's bits are set
    // once more to keep the partial private to the operator.
    await handle.chmod(0o600);
  } catch {
    await handle.close().catch(() => undefined);
    await unlink(partial).catch(() => undefined);
    throw new FixedMessage(MESSAGE_NOT_WRITTEN);
  }
  return handle;
}

/** Closes the partial file, reporting a failure as the write's own line. */
async function closeFile(handle: FileHandle): Promise<void> {
  try {
    await handle.close();
  } catch {
    throw new FixedMessage(MESSAGE_NOT_WRITTEN);
  }
}

/**
 * Puts the finished archive on the requested path without ever replacing a
 * file that is already there: a hard link is created, which the file system
 * refuses when the name has been taken meanwhile, and the partial name is then
 * dropped. A target that appeared during the download is therefore reported
 * as existing rather than silently overwritten.
 *
 * Once the archive is on the requested path, a plain partial this run found
 * taken is cleared as well, so a leftover of an interrupted run never outlives
 * the backup it belonged to. It is cleared only here, never while a run that
 * may still hold it could succeed, and never on this run's own failure.
 */
async function finalize(
  partial: string,
  path: string,
  leftover: string | null,
): Promise<void> {
  try {
    await link(partial, path);
  } catch (error) {
    // A partial that is gone while the requested path is taken means another
    // create won the name and already cleared this run's partial.
    if (isTaken(error) || (await pathExists(path))) {
      throw new FixedMessage(MESSAGE_EXISTS);
    }
    throw new FixedMessage(MESSAGE_NOT_WRITTEN);
  }
  // The archive is now on the requested path under both names; dropping the
  // partial name cannot lose it, so a failure here is not the operator's.
  await unlink(partial).catch(() => undefined);
  if (leftover !== null) await unlink(leftover).catch(() => undefined);
}

/** Writes the archive into the file as it validates every byte it wrote. */
async function download(origin: string, handle: FileHandle): Promise<BackupSummary> {
  const response = await archiveResponse(origin);
  if (response.statusCode !== 200) {
    response.destroy();
    throw statusFailure(response.statusCode);
  }
  const written = { failed: false };
  try {
    return await summarizeBackup(
      Readable.from(teeIntoFile(response, handle, written)),
    );
  } catch (error) {
    // The decoder wraps a failed write into its own refusal; the operator is
    // told the write failed, because that is the part they can act on.
    if (written.failed) throw new FixedMessage(MESSAGE_NOT_WRITTEN);
    throw error;
  } finally {
    response.destroy();
  }
}

/** The fixed line an API answer that is no archive maps to. */
function statusFailure(status: number | undefined): FixedMessage {
  if (status === 409) return new FixedMessage(MESSAGE_NOT_EMPTY);
  if (status !== undefined && status >= 300 && status < 400) {
    // A redirect is never followed: the archive may only come from the origin
    // the command was pointed at.
    return new FixedMessage(MESSAGE_UNREACHABLE);
  }
  return new FixedMessage(MESSAGE_REQUEST_FAILED);
}

/** Asks the API for the installation's archive over one fresh connection. */
function archiveResponse(origin: string): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    let url: URL;
    try {
      url = new URL("/backup", origin);
    } catch {
      reject(new FixedMessage(MESSAGE_UNREACHABLE));
      return;
    }
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const options: RequestOptions = {
      method: "GET",
      // A fresh connection per request: no pooled socket outlives the command.
      agent: false,
      headers: { accept: BACKUP_MEDIA_TYPE },
    };
    const request = send(url, options, (response) => resolve(response));
    request.on("error", () => reject(new FixedMessage(MESSAGE_UNREACHABLE)));
    request.end();
  });
}

/**
 * Streams one validated archive file to POST /restore over a fresh connection
 * and answers the status the API replied with. A connection that is refused,
 * redirected or reset while the archive is on its way is reported as
 * unreachable, and a reply that never completes as a failed request.
 */
function uploadArchive(
  origin: string,
  archive: Readable,
  size: number,
): Promise<number> {
  return new Promise((resolve, reject) => {
    let url: URL;
    try {
      url = new URL("/restore", origin);
    } catch {
      archive.destroy();
      reject(new FixedMessage(MESSAGE_UNREACHABLE));
      return;
    }
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    let settled = false;
    const settle = (status: number | null, message?: string): void => {
      if (settled) return;
      settled = true;
      archive.destroy();
      if (status !== null) resolve(status);
      else reject(new FixedMessage(message ?? MESSAGE_REQUEST_FAILED));
    };
    const request = send(
      url,
      {
        method: "POST",
        // A fresh connection per request: no pooled socket outlives the command.
        agent: false,
        headers: {
          "content-type": BACKUP_MEDIA_TYPE,
          "content-length": String(size),
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        response.on("end", () => settle(status));
        response.on("error", () => settle(null, MESSAGE_REQUEST_FAILED));
        response.on("close", () => {
          if (!response.complete) settle(null, MESSAGE_REQUEST_FAILED);
        });
        // Drain the reply so the single connection can end cleanly.
        response.resume();
      },
    );
    request.on("error", () => settle(null, MESSAGE_UNREACHABLE));
    archive.on("error", () => settle(null, MESSAGE_NOT_READABLE));
    archive.pipe(request);
  });
}

/**
 * Yields the downloaded bytes for the decoder while writing each of them into
 * the file. A connection that dies mid-download ends the iterable: the decoder
 * then refuses the archive because its trailer never arrived. A failed write,
 * in contrast, is recorded and rethrown, because it is the file's own failure.
 */
async function* teeIntoFile(
  source: Readable,
  handle: FileHandle,
  written: { failed: boolean },
): AsyncGenerator<Buffer> {
  const chunks = source[Symbol.asyncIterator]();
  for (;;) {
    let next: IteratorResult<unknown>;
    try {
      next = await chunks.next();
    } catch {
      return;
    }
    if (next.done) return;
    const bytes = Buffer.isBuffer(next.value)
      ? next.value
      : Buffer.from(String(next.value), "utf8");
    try {
      await writeAll(handle, bytes);
    } catch (error) {
      written.failed = true;
      throw error;
    }
    yield bytes;
  }
}

/** Writes every byte of one chunk into the file. */
async function writeAll(handle: FileHandle, bytes: Buffer): Promise<void> {
  let offset = 0;
  while (offset < bytes.length) {
    const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset);
    if (bytesWritten === 0) throw new Error("the file accepted no more bytes");
    offset += bytesWritten;
  }
}

/**
 * Whether this module is the process entry point: importing it must start
 * nothing, while running the compiled file as the command does the work.
 */
function isMainModule(): boolean {
  return typeof require === "function" && require.main === module;
}

if (isMainModule()) {
  void run(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      process.exitCode = 1;
    },
  );
}

async function socialBackup(
  action: string,
  path: string,
  origin: string,
  stdout: CliStream,
) {
  async function request(body?: string) {
    const url = new URL("/social/archive", origin);
    const key = process.env.VEYRA_SOCIAL_OWNER_KEY;
    if (
      !key ||
      !/^[!-~]{32,256}$/.test(key) ||
      url.protocol !== "http:" ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.username ||
      url.password
    )
      throw new FixedMessage(
        "Social backup requires a local API and owner key",
      );
    const response = await fetch(url, {
      redirect: "error",
      method: body ? "POST" : "GET",
      headers: {
        authorization: "Bearer " + key,
        "content-type": "application/json",
      },
      body,
      signal: AbortSignal.timeout(60000),
    });
    if (response.status === 409)
      throw new FixedMessage(
        "Restore requires an empty planner with publishing, sync and renewal disabled",
      );
    if (!response.ok) throw new FixedMessage(MESSAGE_REQUEST_FAILED);
    const result = await response.json();
    if (result.ret !== 0 || !result.data)
      throw new FixedMessage(MESSAGE_REQUEST_FAILED);
    return result.data;
  }
  let content: string;
  if (action === "create") {
    if (await pathExists(path)) throw new FixedMessage(MESSAGE_EXISTS);
    content = JSON.stringify(await request());
  } else {
    const handle = await openReadable(path);
    try {
      if ((await handle.stat()).size > limit)
        throw new FixedMessage("Social archive too large");
      content = await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  }
  let board;
  try {
    board = recover(JSON.parse(content));
  } catch {
    throw new FixedMessage("Invalid social archive");
  }
  if (action === "create") {
    const { partial, handle } = await openPartial(path);
    try {
      await handle.writeFile(content);
      await closeFile(handle);
      await finalize(partial, path, null);
    } catch (error) {
      await handle.close().catch(() => undefined);
      await unlink(partial).catch(() => undefined);
      throw error;
    }
  }
  if (action === "restore") await request(content);
  stdout.write(
    "Social " +
      action +
      " complete (" +
      board.accounts.length +
      " accounts, " +
      board.posts.length +
      " posts, " +
      board.inbox.length +
      " conversation(s))\n",
  );
  return 0;
}
