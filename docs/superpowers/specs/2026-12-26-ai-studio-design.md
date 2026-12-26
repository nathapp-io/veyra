# Guided AI studio for Veyra

26 December 2026 · Planning proposal for the maintainer • No implementation or approval implied

## Why

the maintainer wants to enter one topic and review an entire private production. On CC-009 he had to ask whether the voice was running, what to do after approval, and why the comparison and later spoken sentences were missing. A successful run must explain the topic, show actual progress and deliver a complete draft without requiring him to operate every tool.

## Approach

I recommend a guided topic page. The existing editors remain reachable via Edit details. Chat alone buries long jobs and independent outputs in conversation history. Adding a button across the current tabs leaves people guessing where the result lives. The guided page costs more to build because its progress must survive navigation.

    LLM vs VLM vs VLLM                         Both · Documentary
    Sources ✓   Writing ✓   Narrating 3 of 5   Visuals   Captions   Review
    Recording scene 3 with Puck. You can close this page.
    [Stop]                                      [Edit details]

At rest show one prominent Create draft action, the saved defaults, provider, permitted data and limits. On a new topic allow creation and start together. A plain save, opening Generate or visiting a deep link sends nothing. On a missing provider show Set up AI, on an offline worker show what is waiting. On completion replace progress with the actual post, short copy, video, captions, cover, evidence and a change box. The same page works on a phone. Show only relevant stages for Post or Video.

## Proposed decisions for review

- One explicit consent for a bounded run. Preview templates, destinations and the exact known inputs. Explain that intermediate text goes to the same provider. No credentials, private files or arbitrary web requests. Use a locally indexed corpus of operator-supplied sources with excerpts and provenance. Unavailable evidence pauses for source material. This first release cannot research the unrestricted web.
- Keep AI evidence and outputs in separate private candidates. Require a traceable excerpt for each factual assertion. Flag conflicts. Never mark claims verified by model confidence. Human review of cited claims, the exact script and cut and the post happens on one screen. Reuse current verification and eligibility rules when promoting. No export until approval. No publishing.
- Use the API and PostgreSQL to own a durable run. Preserve memory mode for demonstrations. Browser polling only observes. Reuse the worker's narration, rendering and approved media capabilities with a candidate adapter. Use local deterministic graphics for illustrative motion where appropriate. Never imply generated footage proves a fact. Keep style selection explicit.
- Each stage records its inputs and output version. Cancel fences late work. Retry safe incomplete work. Pause ambiguous provider outcomes. A human edit wins. A change like “slow scene three” replaces that take, timing and dependent video outputs. Keep unrelated copy and media. A new generation needs fresh consent.
- Compare topics must define each term and demonstrate the difference with one example. Check every spoken phrase against captions. Use a synthetic mug and book fixture to test full coverage and correct acronym case. Keep private pilot files outside the repository.

## Delivery

One capability from creation to private review. First establish run boundaries and persistence, then citation-backed writing, media production, review and export. Integrate the page and test fault recovery with synthetic providers before enabling any live run. Keep the manual path usable throughout. No cross-topic agent, public sharing, automatic publication, account redesign or GPU requirement for posts. The builder chooses component composition and internal data structures within these constraints.

## Builder check decisions proposed by Codex

Use one configured Nax-AI text pair per consent, at most eight calls including retries. Local audio, alignment and graphics stay on the worker. Use word timings from local speech recognition, normalized pronunciation aliases and PCM duration to catch missing speech. Pause uncertain results. Review and approve Post and Video independently within one visit. A change to a shared claim blocks both affected outputs. A video-only correction leaves a current Post exportable. Completed private drafts and consent never count as editorial approval.
