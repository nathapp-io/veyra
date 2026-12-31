# SPEC: One shell and grouped Social navigation

## Summary

Every page gets the same navigation, and Social Studio's twelve sections are grouped by job so none is hidden behind a More menu. Web app only. This is the first of three parts. SPEC-025 covers the topic page and SPEC-026 the Social composer.

## Motivation

The studio has four layouts today. The sidebar exists on the topic library only. Opening a topic replaces it, Social Studio has a text link back, and Demo Mode has a third header. Eight of Social's sections sit under More, including Analytics and Accounts.

## Approaches

- **A. Sidebar for areas, tabs inside Social.** The same four items work as a phone bottom bar, and five groups fit one row. Chosen on 31 December 2026.
- **B. Every Social section in the sidebar.** One click on a desktop, but twelve items cannot fit a phone bar.

## Requirements

### R1 One rail on every page

- The rail holds Topics, Archive, Social studio and Nax-AI, in that order, on the library, topic pages, Social Studio, its owner key page and Demo Mode.
- The current area is highlighted. An open topic highlights its collection, Demo Mode highlights Social studio.
- At 900 px and below the rail becomes a bottom bar with the same four items. It replaces the menu drawer. Page content can always scroll clear of it.
- Home, Review, Insights and Settings are not added until those pages exist.

### R2 Moving between areas is safe

- Areas open in the same tab. Moving between Topics and Social is a full page load, so the browser's own leave warning protects unsaved work on both sides.
- With a topic open, Topics and Archive leave the topic. Unsaved work asks first with the existing prompts, and cancelling keeps the topic and the text.
- `/?archive=1` opens the archive. The address follows the collection shown, so a reload keeps it.
- Nax-AI opens its dialog on every page without leaving it.

### R3 Social sections by job

| Group | Sections, first one opens |
|---|---|
| Overview | Overview |
| Plan | Calendar, Weekly plan, Campaigns, Ideas |
| Create | Posts, Media |
| Engage | Inbox |
| Learn | Analytics, Weekly brief, Experiments |
| Settings | Accounts |

- Groups are one row of underlined tabs that fits a 320 px screen. The sections of the current group are a second row when there is more than one.
- Engage shows the number of open conversations when there are any, such as `Engage · 2`.
- While composing, Create is the current group.
- `section=` addresses, landing sections, Back and Forward, filters and draft recovery work as before.

### R4 One header

- Social Studio's top row holds its title, the Demo badge, the live label and Refresh. The Veyra text link goes, because the rail carries the brand. Try Demo Mode moves to the footer.
- A topic page keeps its back link and loses the second logo.
- Demo Mode keeps its Demo Mode label and Reset, with a link back to Social studio.

## Out of Scope

- The topic page pipeline and storyboard (SPEC-025), the composer (SPEC-026).
- Merging the stylesheets beyond the shell, charts in the real Analytics, a command palette.
- The separate private phone review pages.
- API, contract, database and dependency changes.
