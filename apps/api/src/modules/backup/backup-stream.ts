import type { ITransactionManager } from "@nathapp/nestjs-data";
import type { PrismaClient } from "../../generated/prisma/client.js";

/**
 * How many bytes of one stored file a single statement reads. The pool cancels
 * a statement after five seconds, so a file is read in pieces far smaller than
 * the largest one a table may hold.
 */
const READ_CHUNK_BYTES = 8 * 1024 * 1024;

/** One stored file: a qualified table, its byte column and its own key. */
export interface StoredFile {
  /** The schema-qualified, quoted table name. */
  table: string;
  column: "bytes" | "audio";
  /** The key column and the UUID it must equal. */
  key: "id" | "jobId";
  id: string;
  /** The artifact kind, for the one table whose key has two columns. */
  kind?: string;
}

/** Reads one stored file as base64, one bounded piece per statement. */
export async function readStoredFile(db: PrismaClient, file: StoredFile): Promise<string> {
  const kindFilter = file.kind === undefined ? "" : ' AND "kind" = $4';
  const kindValue = file.kind === undefined ? [] : [file.kind];
  const pieces: Buffer[] = [];
  for (let start = 1; ; start += READ_CHUNK_BYTES) {
    const rows = await db.$queryRawUnsafe<{ piece: Uint8Array | null }[]>(
      `SELECT substring("${file.column}" FROM $2::int FOR $3::int) AS piece
         FROM ${file.table} WHERE "${file.key}" = $1::uuid${kindFilter}`,
      file.id,
      start,
      READ_CHUNK_BYTES,
      ...kindValue,
    );
    const piece = rows[0]?.piece;
    // Every file read here was listed by the same snapshot.
    if (piece === null || piece === undefined) {
      throw new TypeError(`Stored file ${file.id} has no bytes`);
    }
    pieces.push(Buffer.from(piece));
    if (piece.length < READ_CHUNK_BYTES) return Buffer.concat(pieces).toString("base64");
  }
}

/**
 * How long a transaction waits for its consumer to ask for another value. A
 * reader that stalls would otherwise keep a pooled connection and a snapshot.
 */
const CONSUMER_IDLE_MS = 60_000;

/** Ends a producer whose consumer stopped or stalled: its transaction rolls back. */
class ConsumerStopped extends Error {}

/** One waiting side of the handoff below. */
interface Waiter<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function waiter<T>(): Waiter<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((onValue, onError) => {
    resolve = onValue;
    reject = onError;
  });
  // A side that is never awaited again must not surface as an unhandled one.
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

type TransactionOptions = Parameters<ITransactionManager["run"]>[1];

/**
 * Yields what `produce` emits from inside one transaction, one value at a
 * time: `emit` resolves only once the consumer took the value and asked for
 * another, so nothing piles up in memory. The transaction starts with the first
 * pull, commits after the last value and rolls back when the consumer stops
 * early or asks for nothing within `idleMs`. A failure of the transaction
 * rejects the pull that is waiting, or the next one.
 */
export async function* streamTransaction<T>(
  tx: ITransactionManager,
  options: TransactionOptions,
  produce: (emit: (value: T) => Promise<void>) => Promise<void>,
  idleMs: number = CONSUMER_IDLE_MS,
): AsyncGenerator<T> {
  let demand = waiter<void>();
  let supply = waiter<IteratorResult<T, void>>();
  const emit = async (value: T): Promise<void> => {
    const taken = waiter<void>();
    demand = taken;
    supply.resolve({ done: false, value });
    const idle = setTimeout(() => taken.reject(new ConsumerStopped()), idleMs);
    try {
      await taken.promise;
    } finally {
      clearTimeout(idle);
    }
  };
  /** Settles with the transaction: the end of the values, or its failure. */
  const finished = tx
    .run(() => produce(emit), options)
    .then((): IteratorResult<T, void> => ({ done: true, value: undefined }));
  finished.catch(() => undefined);
  try {
    for (;;) {
      const next = await Promise.race([supply.promise, finished]);
      if (next.done) return;
      yield next.value;
      supply = waiter<IteratorResult<T, void>>();
      demand.resolve();
    }
  } finally {
    demand.reject(new ConsumerStopped());
    await finished.catch(() => undefined);
  }
}
