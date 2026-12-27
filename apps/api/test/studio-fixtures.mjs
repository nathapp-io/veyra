import { randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { studioPendingExample } from '../dist/modules/topics/studio-store.js';

/** Original synthetic black RGB PNG, no pilot media. */
export function studioCover(width = 1080, height = 1920) {
  const crc = bytes => {
    let n = 0xffffffff;
    for (const byte of bytes) {
      n ^= byte;
      for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
    }
    return (n ^ 0xffffffff) >>> 0;
  };
  const chunk = (name, data) => {
    const type = Buffer.from(name); const size = Buffer.alloc(4); size.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4); checksum.writeUInt32BE(crc(Buffer.concat([type, data])));
    return Buffer.concat([size, type, data, checksum]);
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.alloc((width * 3 + 1) * height))), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}

/** Decides the drafted example as a creator would, when the run is waiting for one. */
export async function decideExample(store, topicId, runId, decision = 'use', wish = undefined) {
  const run = await store.readRun(topicId, runId);
  const pending = run && ['queued', 'running'].includes(run.status) ? studioPendingExample(run) : null;
  if (!pending) return null;
  const action = { kind: 'example', requestId: randomUUID(), expectedVersion: run.version, decision, candidateId: pending.id, ...(wish === undefined ? {} : decision === 'answer' ? typeof wish === 'string' ? { answer: wish } : wish : { wish }) };
  return store.applyStudioAction({ topicId: run.topicId, runId: run.runId, action, payload: JSON.stringify(action) });
}
