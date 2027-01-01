# SPEC: Prepare posts and set reminders

## Summary

When a creator approves a Post, Veyra can write a version for each chosen account, pick a free time and set a reminder. Versions with anything to look at wait as drafts instead. A reminder tells the creator that a post is due. It never publishes. This is the third level of automatic work, after `Off` and `Draft only` in [SPEC-031](SPEC-031-draft-only.md). It reuses the versions of [SPEC-028](SPEC-028-post-versions.md), the checks of [SPEC-033](SPEC-033-ready-checks.md) and the messages of [SPEC-032](SPEC-032-telegram-notices.md).

## Motivation

An approved Post is finished work that reaches nobody yet. The creator still opens Social studio, chooses accounts, asks for versions, reads a request, copies each one and thinks of a time. That is the same decision for every Post. And a reminder that nobody sees is no reminder: today it shows only on an open page.

## Goals

- One approval of a Post leads to planned posts, without another visit.
- The creator can see what Veyra wrote and has not been read by a person.
- A due post reaches the creator's phone.

It has failed, even if it works, when something is published without an approval of that post, when a request is sent that nobody agreed to, or when a doubtful text looks finished.

## Approaches

- **A. Set the reminders, and hold back what has a warning.** Least work for the creator. A caption may be read for the first time when it is due, so it is marked until then. **William chose this on 1 January 2027.** It follows the decision of 31 December 2026 that the AI schedules reminders inside rules set per brand.
- **B. Suggest a plan that the creator confirms.** Everything is read first, but every Post needs another visit.
- **C. Suggest times only.** No AI cost, but the creator still writes every version.

## Requirements

### R1 Turning it on

- Social studio, under Settings, gains `Automatic reminders` for each brand. It is set there and not on the Brands page, because accounts need the owner key. The Brands page shows that it is on and links to it.
- It needs a brand profile whose name matches the Social brand, whatever its case, and that profile at `Draft only`. Otherwise the page says what is missing. It is not offered without a database, or in Demo Mode.
- The creator chooses and then confirms, in one review:
  - 1 to 6 accounts of that brand, on X or Facebook
  - a full hour from 8:00 to 21:00, Malaysia time, starting at 20:00
  - posts a week for each account, 1 to 7, starting at 3
- The review also shows the provider and model, the text sent, the numbered instructions, one AI request for each approved Post and at most 10 a day for the brand, and that Veyra does not know what a request costs. The text sent is the title and text of the approved Post, each account's network and language, and the brand profile.
- It ends with the consent of `Draft only`. Changing any choice shows and confirms the review again. Turning it off is one click and leaves `Draft only` on.
- Changing the limit or the end date of `Draft only`, or continuing after a pause, keeps this level and its choices. Turning `Draft only` off, letting it end, or another model turns this level off, and it needs its own review again. `Draft only` by itself keeps its own consent, text and limits exactly as they are.
- Instagram and TikTok accounts are listed but cannot be chosen, with the reason: a written post has no image or video.

### R2 Which Posts

- A Post counts when it is approved while the level is on, its topic has that brand and is active, and no post in Social came from that topic, whatever its state.
- The approval itself records the Post as work to do, with its revision and time, because approvals have no time today. Posts approved earlier have no record and are never prepared. An approval given while the brand is paused is recorded and waits for `Continue`.
- Each topic is used once, from the moment its request is sent. A later revision of the Post is never prepared again by itself. Existing posts then show `The source changed`, as today.
- While the level is on, the review of a Post says `Veyra prepares posts for 2 accounts after you approve`, with a choice `Not this one`.
- Veyra waits five minutes after the approval, and the page offers `Not this one` during that time. An approval cannot be withdrawn, but a newer revision, changed evidence or an archived topic before the request also sends nothing. Approving the newer revision starts again.

### R3 Writing the versions

- Veyra looks about once a minute and handles one Post at a time, oldest approval first.
- It sends the request of SPEC-028, built by the same code, without account names or ids. Before sending it checks again that the consent holds, the model is the agreed one and the exact revision is still approved with current evidence.
- Accounts that are paused, removed or moved to another brand since are left out. With none left, nothing is sent. Paused, ended and turned-off consents stop the next request.
- The Post is claimed before the request is sent, and the answer is stored before posts are made from it. A restart or two processes never send the same request twice, and a crash after the answer makes the posts without a new request.
- A request without a usable answer is never repeated by itself. Automatic reminders lists the Post with `Write versions`, which opens the composer, and `Dismiss`. Either a post from that topic or `Dismiss` ends the entry.
- A request the model did not answer counts as an unanswered run in SPEC-031, so two in a row of either kind, by the time they were sent, pause the brand. An answer that cannot be read does not count.
- A Post over the day's limit waits until after midnight, Malaysia time.

### R4 Reminder or draft

Each version becomes one planned post, linked to the approved revision. Together they have one plan, as from the composer.

- All are saved as drafts first. Then each is checked in the order of the accounts, against the posts that exist and those before it in the same plan. A refusal leaves that one a draft and the others as they are.
- It gets a reminder when every check of SPEC-033 is fine, no link of the Post was lost, and a time is free.
- Otherwise it is a draft, and its history says why: the name of the check, `A link is missing`, or `No free day in two weeks`.
- A check that could not run counts as a warning.
- An account the answer left out gets no post, and the history of the others says so. One account never holds back another.
- X keeps its own rule about similar posts. Of two similar X versions the first can have a reminder and the second is a draft.

### R5 Choosing the time

- The first free day from tomorrow, within 14 days, at the agreed hour.
- A day is free for an account when it has no reminder and no posted post on it, and fewer than the agreed number in that week, Monday to Sunday, Malaysia time. Posts planned by hand count.
- A draft shows the time its reminder would have had, or tomorrow at the agreed hour when no day is free. It does not hold that day.
- The accounts of one Post are placed independently, so they may share a day.
- The creator can change the time like that of any other post. Veyra never moves a post again.

### R6 Not read yet

- A post made this way says `Prepared by Veyra`. Until the creator has read it, it also says `Not read yet`.
- `Mark as read` stands beside the text. Editing the text, setting the reminder by hand, approving live publishing and recording the post as posted count as reading too. Changing only the time does not.
- Posts can be filtered by `Not read yet`.
- For Malay and Chinese the post repeats that someone who reads the language should check the wording.

### R7 What waits

Two places tell the creator, both with counts only: a `Social` line on Review, which links to Social studio, and Telegram when notices are on.

| Message | What counts | Until |
|---|---|---|
| `1 post to put out` | A reminder whose time has come | It is posted, moved, paused or cancelled |
| `1 post draft to check` | A draft Veyra made that is not read yet, or a due reminder whose source changed | It is read, or the changed one is corrected, posted, paused or cancelled |
| `1 Post without versions` | An entry of R3 | It is dismissed or has a post |

- These count for the brands that have this level on, including reminders set there by hand, and for posts Veyra made before the level was turned off. With the level never turned on, Review and Telegram stay as they are.
- Posts approved for live publishing are never counted as posts to put out. A due reminder with a changed source counts only as one to check.
- A due reminder does not wait the five minutes of SPEC-032. The 30 minutes between messages and the quiet hours stay, so a message may come up to half an hour late.
- Telegram tells each item once, and a moved reminder again at its new time. A reminder more than 24 hours past its time is not sent any more, and neither is what already waited when notices or this level were turned on. Review lists both.
- Review gets the counts from a read of its own that needs no owner key. It answers with numbers and never with a title, caption, account or id.

### R8 Stopping

- `Stop all automatic work` and turning the level off prevent every further request. An answer that arrives afterwards is dropped.
- Reminders and drafts already made stay, because they only notify. The page says how many unread reminders remain and offers `Pause unread reminders`.

### R9 Storage and safety

- Nothing in this spec creates a live approval or publishes. Live publishing keeps its own confirmation for each post.
- One migration that only adds: for each topic the recorded approval, what became of it, and the stored answer until its posts exist. The choices of R1 belong to the brand's consent. The marks of R6 are stored in the planned post, without a new column. Older posts have none and read as made by hand.
- Posts are saved with the planner's usual version check. When another change came first, Veyra reads again and repeats the checks and the choice of time, without another request.
- Backups leave the choices and the records out, and a restore starts with the level off. The social backup accepts and keeps the marks of R6, older backups restore as before, and reminders return paused, as today.
- Logs and errors name ids, counts and the name of a check, never a title, caption, account name or answer.

## Out of Scope

- Instagram, TikTok, video cuts, images and AI-made image descriptions. Videos come next.
- Times learned from results or experiments, several times a day, and other time zones.
- Preparing posts from Posts that were approved before the level was turned on.
- Publishing, and any change to live approval.
- Names, links or buttons in Telegram messages.

## Known Limits

- The checks find changed numbers and links, leftovers and avoided words. A wrong fact in plain words passes them and gets a reminder. `Not read yet` is the protection.
- Nobody has judged the model's Malay and Chinese yet.
- The computer has to be awake and the studio running. A reminder that came due meanwhile is told at the next start, if that is within 24 hours.
- Two X accounts of one brand often get similar versions, so the second may wait as a draft.
- The best hour is the creator's guess. Veyra does not claim to know it.

## Acceptance

- With the level never turned on, every existing request, page and message stays as it is, and `Draft only` brands need no new consent.
- Approving a Post for two accounts sends one request after five minutes and makes two posts, also across a restart and with two processes.
- A crash after the answer leads to the posts without a second request. A crash before it leads to none, and Review lists the Post.
- A newer revision, changed evidence, an archived topic, `Not this one`, an ended consent, another model, a paused brand and `Stop all automatic work` each prevent the request.
- A version with a changed number, a lost link, Markdown or an avoided word is a draft with its reason. The clean version beside it has a reminder.
- With three posts already in a week at a limit of three, the next goes to the following Monday. With no free day in 14 days it is a draft.
- A planned post added by hand at the same moment is never overwritten, and no account gets two posts on one day.
- A due reminder sends one count, at most once. A moved one is told again. A posted one and one from two days ago are not told, and one with a changed source counts as one to check.
- Turning the level on with old reminders in the calendar sends nothing about them.
- A social backup with and without the new marks restores.
- Veyra's posts show `Not read yet` until one of the actions in R6.
- No post made this way is ever sent to a network without its own live approval.
- No title, caption, account name or id appears in a message, log or keyless response, checked with marked test data.
- Every model, Telegram and network request in the tests goes to a local stand-in.
- Both stores behave alike, and the pages work by keyboard and at 320, 390, 1000 and 1440 px.

## Calls made while writing

These were not discussed with William. Each can be changed before the build:

1. X and Facebook first, written Posts only.
2. At most one post a day for each account, and 20:00 and 3 a week as starting values.
3. Five minutes between approval and request.
4. Any warning at all makes a draft, not only a blocking one.
5. For a brand with this level on, Telegram also announces reminders set by hand.
6. Turning the level off keeps the reminders that exist.
7. A topic whose posts were all cancelled is not prepared again.
