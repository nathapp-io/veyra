# V03 local plan review

Extracted directly from [the spec](../../../docs/specs/SPEC-003-sources-and-claims.md) after provider access was blocked. No Nax model run. Verified exact ordered equality of all 57 criteria across five stories (3, 14, 14, 12, 14). Each story stays within the context and sizing limits. Dependencies form a single chain. The final story reads two files created by US-004. The external workflow has not validated this local plan.

## Local implementation

Story status reflects manual implementation and verification. No automated Nax execution or routing took place. The contracts compile in both consumers. Shared test helpers cover both stores and the two web stories. The database suite uses isolated PostgreSQL 16 schemas. Three existing outage scenarios rename the fixture table because dropping it now violates the research foreign key. The built studio also completed an unmocked loopback smoke test through Fastify, including reopening a verified claim.
