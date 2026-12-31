# SPEC: Let Veyra draft on its own

## Summary

A creator can let Veyra prepare drafts for topics they pick, under one standing consent for each brand. Every brand starts at Off. At `Draft only`, Veyra starts draft runs by itself, within a daily limit and until an end date. Everything it prepares waits on the Review page. It never verifies a claim, saves, approves, schedules or publishes. This is the last of four parts, after [SPEC-027](SPEC-027-brand-profile.md), [SPEC-028](SPEC-028-post-versions.md) and [SPEC-029](SPEC-029-review-queue.md). [SPEC-030](SPEC-030-save-finished-drafts.md) made such drafts worth keeping.

## Motivation

Starting a draft takes a form, a review of the exact request and a confirmation, for each topic. A creator with ten topics repeats the same decision ten times and then waits for each run.

## Approaches

- **A standing consent for each brand.** The creator decides once what may be sent, where, how much and until when, and picks the topics. Proposed.
- **Start several topics with one click.** One confirmation for a chosen list, with nothing running later. Simpler and safer, but the creator still has to come back for every batch, and it would not lead to reminders later.
- **An agent that chooses its own topics and steps.** Most freedom, but cost and content cannot be stated before consent.

## Changes to the approved design

- **Two levels now, the third later.** `Prepare and schedule reminders` needs social accounts, stored post versions and proposed times. None of them exists in an installation without accounts, and versions are not stored at all. It gets its own spec, and the page does not show a level that does nothing.
- **Automatic drafts stop at the example.** A run asks the creator to accept its example before the copy is written. That check stays, so an automatic run prepares the evidence and the brief, then waits. Accepting the example lets it finish.

## Requirements

### R1 The level of a brand

- A brand's page gains `Automatic work` with `Off` and `Draft only`. Off is the default, also for existing brands and after a restore.
- Turning on `Draft only` first shows what is agreed to:
  - the provider and model
  - the kinds of text sent: topic title, sources and claims, excerpts from the source catalog, the brand profile, and the drafts of the same run
  - the numbered instructions, as in the review of a single run
  - drafts a day, 1 to 10, starting at 3, each with at most 8 AI requests
  - the end date, at most 90 days ahead, starting at 30
  - that Veyra does not know what a request costs, and that a cost limit belongs in the AI gateway or at the provider
- Changing the limit or the end date shows and confirms it again, and drafts that already wait stay part of it. After a turn-off, an end or a change of model, waiting drafts need their own consent. Turning it off is one click without a question.
- Editing the brand keeps the consent, because the creator wrote the edit. Another provider or model, or a new kind of text, pauses the brand until the creator confirms again.

### R2 Picking topics

- The Overview of a topic with a brand gains `Let Veyra draft this`. New topic has the same choice, never ticked in advance.
- A picked topic is drafted when its brand is at `Draft only` and it is active, has no draft run, no saved Post or script, and at least one source excerpt to write from.
- The Overview says what a picked topic waits for: its turn, today's limit, a source, or a brand that is off, paused or ended.
- A pick belongs to the brand the topic had then. Another brand needs a new pick, and so does coming back.
- A pick is used once. When the run starts the pick is cleared, and Veyra never starts that topic again by itself.

### R3 Starting drafts

- Veyra looks for work about once a minute, takes the oldest pick first, and writes one automatic draft at a time.
- It starts a run with the same preparation, evidence rules and limits as one started by hand. The run records that Veyra started it, under which consent, and the exact text it was allowed to send.
- The daily limit counts runs started by Veyra for that brand since midnight, Malaysia time, whatever became of them.
- No new draft starts while five automatic drafts are unsaved, so work does not pile up. Stopped runs and archived topics do not count.
- A restart, or two processes, never starts the same topic twice.

### R4 Waiting and finishing

- An automatic run waits for its example until the consent ends, instead of one hour. Accepting or changing the example continues it within the same 8 requests.
- A run that stops is not retried by itself beyond the retries every run has. It appears on Review as stopped.
- Changed evidence, a changed topic or an archived topic stops an automatic run as it stops any other. Continuing then needs the usual consent for that run.
- When a consent has ended or was turned off, a waiting run asks for the usual consent before its next AI request.

### R5 Stopping

- `Stop all automatic work` stands on the Brands page and on Review while any brand is at `Draft only`. It turns every brand off and stops the automatic runs that have not finished writing. Finished drafts stay.
- A request already sent may still be billed. Its answer is dropped.
- A brand pauses itself when two automatic runs in a row stop because the AI did not answer, for example when the gateway's cost limit is reached. The page says so and offers `Continue`.

### R6 Seeing what happened

- The brand shows today's drafts against the limit, the AI requests of the drafts started today and in the last 30 days, and the end date.
- Rows on Review that came from Veyra's own runs say `Prepared by Veyra`. The run page says the same, with the date of the consent.
- A consent that ends within three days is listed on Review with `Renew or let it end`.

### R7 Storage and safety

- Levels, consents and picks are stored in both stores. PostgreSQL gains one migration that only adds.
- Backups leave them out, and a restore starts with everything off, so restored data never starts paid work.
- Nothing automatic can verify a claim, accept an example, save, approve, schedule, publish or change a limit.
- Errors and logs name ids and counts, never titles, sources, profile text or drafts.

## Out of Scope

- `Prepare and schedule reminders`, automatic post versions, and notifications by Telegram or email.
- Choosing topics, finding sources, and drafting a topic without a brand.
- Reading prices or limits from the gateway.

## Known Limits

- Veyra limits drafts and requests, not money. Only the gateway or provider can stop spending at an amount.
- The computer has to be awake and the studio running. Missed time is not made up beyond the daily limit.
- Narration and video for an accepted draft still need the local worker.
- The studio has no login. Whoever can open it can turn this on, as they can start a paid run today.

## Acceptance

- With every brand off, no request is ever sent without a confirmation, and all existing requests stay byte for byte the same.
- A picked topic of an enabled brand is drafted up to its example, once, also across a restart and with two processes.
- The fourth topic of the day waits at a limit of three, and is drafted after midnight Malaysia time.
- An ended consent, another model, a paused brand and `Stop all automatic work` each prevent the next request.
- Accepting an example a day later finishes the draft without a new consent, and asks for one after the consent ended.
- Five waiting drafts hold the sixth back.
- A restored backup starts nothing.
- Both stores behave alike, and the pages work by keyboard and at 320, 390, 1000 and 1440 px.
