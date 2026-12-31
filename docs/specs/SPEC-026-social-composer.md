# SPEC: Social composer

## Summary

Each account in the composer gets one compact card: the text first, one Improve menu, and a live preview beside it. An AI suggestion can be used with one button, and an account's language can be corrected. This is the last of three parts after [SPEC-024](SPEC-024-one-shell.md) and [SPEC-025](SPEC-025-topic-pipeline.md).

## Motivation

A card shows Reset above the text it would erase, several full-width buttons of equal weight, and a preview far below the text. A suggestion has to be copied and pasted by hand. Language is free text and cannot be changed after an account is created.

## Approaches

- **A card per account, preview beside the text.** Every caption stays visible before scheduling. Chosen on 31 December 2026.
- **One editor with a tab per account.** Shorter, but a caption could be scheduled unseen.

## Requirements

### R1 Account card

- Cards are one per row. The heading is the network icon, network and account name, with the language as a tag.
- Order: caption, character count, time, then Improve. A `⋯` menu holds `Reset to starting values`, which still asks first.
- A preview sits beside the text and follows it as it is typed. At 760 px and below it folds under `Show preview`.
- Menus open and close by keyboard, close on Escape and when focus leaves, and return focus to their button.

### R2 Improve

- One menu with `Adapt for this account` and `Suggest hashtags`. Both open the existing request review. Nothing is sent without `Send to model`.

### R3 Use this

- After an answer to an Improve request the review shows the caption as it would become, and `Use this` puts it in that account's caption. `Copy suggestion` stays.
- An adapted caption replaces the text. Hashtags are added on a new line at the end, without any the caption already has, whatever their case. An answer without a new hashtag says so and offers no `Use this`.
- Only that account's caption changes. Time, other accounts and the starting copy stay. Nothing is saved, scheduled or posted.
- Requests from other sections keep only `Copy suggestion`.

### R4 Language

- A new account chooses English, Malay or Chinese (Simplified).
- Each account in Settings has a language choice that saves at once. An account in another language shows it as the current choice and keeps it until changed.
- The API gains one planner change, `{ op: "language", id, language }`, with the same text rules as creating an account and the same stale-write protection as pausing. It changes nothing but the language: posts, captions, schedules and connections stay.

## Out of Scope

- Generating variants for all accounts at once, character limits per network, translation of existing captions.
- A database change, a new dependency, Demo Mode.
