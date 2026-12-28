import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { studioEdited } from '../dist/modules/topics/studio-edit.js';

const lines = ['One.', 'Two is short.', 'Three.', 'Four.', 'Five.'];
const fact = (text, id = 'c1') => ({ kind: 'factual', text, citations: [id] });
const base = { id: randomUUID(), runId: randomUUID(), version: 3, inputDigest: 'a', dependencies: ['step'], citations: [] };
const post = { ...base, shape: 2, output: 'Post', blocks: [fact('First.'), fact('Second.')], short: lines.join(' '), shortBlocks: lines.map(line => fact(line)) };
const video = (owner, shortBlocks = lines.map(line => fact(line))) => ({ ...base, id: randomUUID(), version: 4, shape: 2, output: 'Video', short: lines.join(' '), shortBlocks, shortCitationOwner: owner,
  storyboard: { style: 'Simple', scenes: lines.map((line, i) => ({ seconds: 4, line, caption: `Caption ${i}`, note: 'Note' })) }, sceneCitations: lines.map(() => ['c1']) });

test('a corrected paragraph makes one new Post version and leaves the old one alone', () => {
  const before = structuredClone(post);
  const [next, ...rest] = studioEdited({ post, video: video('Post'), version: 7 }, { part: 'paragraph', index: 1, text: 'Better.' });
  assert.equal(rest.length, 0); assert.deepEqual(post, before);
  assert.deepEqual(next, { ...post, id: next.id, version: 7, blocks: [post.blocks[0], fact('Better.')] });
  assert.notEqual(next.id, post.id);
});
test('a corrected scene keeps the short copy equal to the spoken lines, in the Post too', () => {
  const source = video('Post');
  const [nextPost, nextVideo] = studioEdited({ post, video: source, version: 7 }, { part: 'scene', index: 1, text: 'Two is clear.' });
  assert.equal(nextVideo.storyboard.scenes[1].line, 'Two is clear.');
  assert.deepEqual(nextVideo.storyboard.scenes[1], { ...source.storyboard.scenes[1], line: 'Two is clear.' });
  for (const item of [nextPost, nextVideo]) {
    assert.equal(item.short, 'One. Two is clear. Three. Four. Five.');
    assert.equal(item.shortBlocks.map(b => b.text).join(' '), item.short);
    assert.deepEqual(item.shortBlocks[1].citations, ['c1']);
  }
  assert.deepEqual([nextPost.version, nextVideo.version], [7, 8]);
  assert.deepEqual(nextPost.blocks, post.blocks);
});
test('short copy that is split differently still matches the lines', () => {
  const [joined] = studioEdited({ post: null, video: video('Video', [fact('One. Two is short.'), fact('Three. Four. Five.')]), version: 7 }, { part: 'scene', index: 1, text: 'Two $& more.' });
  assert.deepEqual(joined.shortBlocks.map(b => b.text), ['One. Two $& more.', 'Three. Four. Five.']);
  const [across] = studioEdited({ post: null, video: video('Video', [fact('One. Two'), fact('is short. Three. Four. Five.')]), version: 7 }, { part: 'scene', index: 1, text: 'Two.' });
  assert.deepEqual(across.shortBlocks, [{ kind: 'plain', text: 'One. Two. Three. Four. Five.' }]);
});
test('refuses what it cannot correct', () => {
  const both = { post, video: video('Post'), version: 7 };
  for (const [parts, edit] of [
    [both, { part: 'paragraph', index: 2, text: 'No such paragraph.' }],
    [both, { part: 'paragraph', index: 1, text: 'Second.' }],
    [both, { part: 'paragraph', index: 1, text: 'x'.repeat(4000) }],
    [both, { part: 'scene', index: 5, text: 'No such scene.' }],
    [both, { part: 'scene', index: 1, text: 'Two is short.' }],
    [both, { part: 'scene', index: 1, text: 'x'.repeat(4000) }],
    [{ ...both, post: null }, { part: 'paragraph', index: 0, text: 'Nothing written.' }],
    [{ ...both, video: null }, { part: 'scene', index: 0, text: 'Nothing written.' }],
    [{ ...both, video: { ...video('Post'), shape: 1 } }, { part: 'scene', index: 0, text: 'Too old.' }],
  ]) assert.equal(studioEdited(parts, edit), null, JSON.stringify(edit).slice(0, 80));
});
