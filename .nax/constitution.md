# Veyra engineering rules

## Product

- Keep posts usable without a GPU, voice model or media worker.
- Accept Post, Video and Both. Require Color, Simple or Documentary for video.
  Discard the style for post-only topics.
- Keep drafts private. Require explicit approval for publication.

## Boundaries

- Run the API on Node through the Nathapp Fastify bootstrap. Keep DTO validation
  at the HTTP boundary and business logic in Nest services.
- Keep shared request and response types in @veyra/api-client. Use type-only
  imports in consumers and preserve the Nathapp response envelope.
- Keep AI integration on the server behind Nax-AI. Avoid direct inference
  engine dependencies. The local studio must start without model credentials.
- Keep unauthenticated servers on loopback. Use synthetic fixtures. Exclude
  credentials, private media and generated outputs from commits and logs.

## Verification

- Use Bun workspace scripts and the committed lockfile. Keep TypeScript strict.
- Exercise API changes through Fastify injection with Node's test runner.
  Cover invalid input and event payloads alongside successful responses.
- Check visible web changes in the browser. Run lint, type checks, tests and
  builds before handing off. Document any checks that could not run.
