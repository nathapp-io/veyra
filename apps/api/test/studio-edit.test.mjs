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

const grid = { layout: 'grid', title: 'Old title', subtitle: 'Old', items: [{ name: 'A', text: 'a' }, { name: 'B', text: '' }], highlight: 2 };
const ask = { layout: 'ask', title: 'Ask', subtitle: '', items: ['You ask', 'It checks', 'It says'].map(name => ({ name, text: 'words' })), highlight: null };
const drawn = { ...video('Post'), sceneGraphics: [grid, ask, null, null, null] };
const said = { title: 'New title', subtitle: '', items: [{ name: 'A', text: 'better' }, { name: 'B', text: '' }] };
test('a corrected drawing keeps its layout, its emphasis and every other word of the script', () => {
  const [next, ...rest] = studioEdited({ post, video: drawn, version: 7 }, { part: 'drawing', index: 0, words: said });
  assert.equal(rest.length, 0);
  assert.deepEqual(next, { ...drawn, id: next.id, version: 7, sceneGraphics: [{ layout: 'grid', ...said, highlight: 2 }, ask, null, null, null] });
  assert.equal(drawn.sceneGraphics[0], grid);
});
test('a scene without a drawing gets a title card with the creator\'s words', () => {
  for (const source of [drawn, video('Post')]) {
    const [next] = studioEdited({ post, video: source, version: 7 }, { part: 'drawing', index: 4, words: { title: 'My title', subtitle: 'Mine', items: [] } });
    assert.deepEqual(next.sceneGraphics[4], { layout: 'card', title: 'My title', subtitle: 'Mine', items: [], highlight: null });
    assert.equal(next.sceneGraphics.length, 5);
  }
});
test('a drawing may use the invisible joiners some scripts need, but no other hidden character', () => {
  const titled = title => studioEdited({ post, video: drawn, version: 7 }, { part: 'drawing', index: 0, words: { ...said, title } });
  assert.equal(titled('می\u200cخواهم')[0].sceneGraphics[0].title, 'می\u200cخواهم');
  for (const hidden of ['\u200b', '\u202e', '\ufeff', '\u0007']) assert.equal(titled(`a${hidden}b`), null);
});
test('refuses drawing words the layout cannot show', () => {
  for (const [index, words] of [[0, { ...said, items: said.items.slice(1) }], [0, { title: grid.title, subtitle: grid.subtitle, items: grid.items }], [0, { ...said, title: '' }], [5, said],
    [1, { title: 'Ask', subtitle: '', items: ask.items.map(item => ({ ...item, text: '' })) }], [2, said]]) {
    assert.equal(studioEdited({ post, video: drawn, version: 7 }, { part: 'drawing', index, words }), null, JSON.stringify(words));
  }
  const documentary = { ...drawn, storyboard: { ...drawn.storyboard, style: 'Documentary' } };
  assert.equal(studioEdited({ post, video: documentary, version: 7 }, { part: 'drawing', index: 0, words: said }), null, 'footage shows no words');
});
