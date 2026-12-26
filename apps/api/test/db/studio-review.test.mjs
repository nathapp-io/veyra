import test from 'node:test';
import { openStorage } from '../storage-context.mjs';
import { reviewFixture, sharedReviewCases, reviewEdgeCases } from '../studio-review-cases.mjs';
import { createTopicFixture, databaseSkipReason } from './fixtures.mjs';
for (const [ac, name, scenario] of [...sharedReviewCases, ...reviewEdgeCases.map(([name, fn]) => ['edge', name, fn])]) {
  test(`US-009 AC-${ac} ${name} in PostgreSQL across sessions`, { skip: databaseSkipReason() }, async t => {
    const fixture = await createTopicFixture(); t.after(() => fixture.close());
    const cleanup = { defer: fn => t.after(fn) };
    const store = await openStorage(fixture.url, cleanup);
    const second = await openStorage(fixture.url, cleanup);
    await scenario(await reviewFixture(store, second));
  });
}
