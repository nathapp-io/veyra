# SPEC: Social Studio quick fixes

## Summary

Small fixes that make Social Studio readable on a first visit and on a phone. They finish the "one clear path" step that [SPEC-022](SPEC-022-one-clear-path.md) started on topic pages. Web app only.

## Requirements

### R1 Plain dates

- A time reads `Thu 31 Dec, 12:45 pm`. A day reads `Thu 31 Dec`. A week reads `28 Dec to 3 Jan`.
- Times are always Malaysia time, whatever the browser's own time zone.
- Add the year when it is not the current Malaysian year: `Wed 2 Apr 2025, 9:00 am`. A range is judged by its first day, and then shows the year on both ends: `30 Dec 2024 to 5 Jan 2025`.
- The page footer says once: `All times are Malaysia time (MYT, UTC+8).` The filter row and displayed times no longer repeat it.
- Input values and field labels, confirmation dialogs, downloaded files and model prompts keep their current format, including MYT.

### R2 Plain words

| Today | New |
|---|---|
| Temporary demo · resets on restart · Manual delivery | A `Demo` badge that opens to an explanation |
| PostgreSQL · Manual delivery | Nothing |
| … · Live controls enabled | `Live controls enabled`, always visible when live is on |
| 0 of 2 destinations recorded in this view | `Not posted yet`, `1 of 2 posted` or `Posted to all 2` |
| rendition | `version`, see the plan for each label |

The posted count covers every destination of the post that is not cancelled, including those hidden by a filter. Internal names keep the word rendition.

### R3 Compact counts

On Posts and Calendar the four large count tiles become one row of filter chips such as `Drafts · 2`. A zero count is hidden unless its filter is active. Activating an active chip clears the filter. The Overview tiles stay.

### R4 Empty Analytics

With no recorded post in the selection, Analytics explains what to do and offers `Open Posts`. It shows no progress bar, window buttons or report button. Importing a historical post stays available. A campaign with no recorded post shows no progress bar either.

### R5 First visit

With no account in the studio, guided setup is open and explains the two steps to a first account, with the demo as the second option. It closes by itself after the first account is added. With an account present it starts closed, as today, unless the address has `setup=1`.

### R6 Quick tags

Remove the Quick tags row. It turns common words into tags, such as `#here`, and a common-word list would be needed for every caption language. `Suggest hashtags` stays.

## Out of Scope

- A shared app shell, new navigation and the composer layout. These belong to SPEC-024 and later.
- Grouping one post's destinations into one card.
- Demo Mode at `/social/demo`, and topic pages.
- API, contract, database and dependency changes.
