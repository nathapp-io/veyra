# SPEC: Tell the creator on Telegram

## Summary

Veyra can send a short Telegram message when work it did in the background starts to wait for the creator. The message gives numbers and kinds, such as `1 example to check`, and no title or text. It is off until the creator turns it on. It follows [SPEC-029](SPEC-029-review-queue.md), which lists what waits, and [SPEC-031](SPEC-031-draft-only.md), which prepares drafts while nobody is looking.

## Motivation

A draft that Veyra started by itself stops at its example until the creator accepts it. Today that shows only on an open Review page. A creator who does not look loses days, and the consent may end first.

## Approaches

- **A Telegram bot of the creator's own.** Works on a phone anywhere, costs nothing and needs no address reachable from outside. Each creator makes a bot once. Proposed.
- **Email.** Everyone has it, but it needs a mail server with a password, and short notices are easily lost there.
- **Browser notifications.** No third party for the text, but the studio runs on a loopback address, so a phone would get nothing.

## Requirements

### R1 Setup

- The server reads `VEYRA_TELEGRAM_BOT_TOKEN` and `VEYRA_TELEGRAM_CHAT_ID` at start. Both are needed. The chat must be a private chat with one person, not a group or a channel.
- The studio has no login, so the page never accepts, shows or changes either value. It says only whether both are set, and how to set them.
- A malformed value counts as not set, and the log names the setting without its value.

### R2 Turning it on

- Review gains a `Telegram` line with its state: not set up, off, on, or on with a problem.
- Turning it on first shows what will be sent, to which service, and an example message. Turning it off is one click.
- `Send a test message` sends one fixed text, at most once every ten seconds, and says whether Telegram took it. It works while notices are off.

### R3 What is worth a message

| Message | When |
|---|---|
| `1 example to check` | A draft run waits for its example |
| `1 draft to read` | A draft run wrote all its text and a draft can be saved, also while its narration and video still wait for the local worker |
| `1 stopped draft` | A draft run is blocked or failed, under the same rule as on Review |
| `1 cut to review` | The newest render of an approved script finished and has no decision |
| `Automatic work is paused` | Veyra paused a brand by itself |
| `Automatic work ends soon` | A consent ends within three days |

- Review lists such a Post too. Until now a run that waited for the local worker counted as work in progress, so its finished Post was not listed anywhere. A script can be saved only with its render, so it follows when the run is done.
- Runs the creator started count too, because a run takes minutes and the page may be closed.
- Claims to verify, saved work to review and requested changes send nothing. They follow from the creator's own clicks.
- Skipping a row on Review does not reach the server, so it does not stop a message.

### R4 When it is sent

- Veyra looks once a minute. Something has to wait for five minutes before it counts, so a creator who is already deciding hears nothing.
- Everything new goes into one message, and messages are at least 30 minutes apart.
- Nothing is sent between 22:00 and 08:00, Malaysia time. What is still waiting at 08:00 goes into one message then.
- Each item is told once. It is told again only when it changed, such as a prepared-again run. There are no repeated reminders.
- Work that already waits when notices are turned on is not sent.
- Something handled before its message is due is left out.

### R5 What is sent

- One message with the numbers and kinds from R3, and the words `Open Review in Veyra`. No link, because the address works only on the creator's computer.
- Never a title, brand name, source, claim, draft, id, address or error text.
- Requests go only to `https://api.telegram.org`, without following redirects, with a ten second limit. Veyra sends and never reads messages, so nothing can be approved or started from Telegram.

### R6 When sending fails

- No answer, a server error or a rate limit is tried again later, waiting longer each time up to an hour, and as long as Telegram asks.
- A refused token or chat stops further tries until the server restarts or the creator sends a test. Review then says that Telegram refused and what to check.
- Sending never delays or changes a draft run, a render or a page.

### R7 Storage and safety

- The on or off state and what was already told are stored in both stores, as ids and opaque marks. PostgreSQL gains one migration that only adds. Entries for work that no longer waits are removed.
- Two processes never send the same message, except after a crash between sending and recording.
- Backups leave both out, and a restore starts with notices off.
- The token appears in no log, error, response or backup. It is part of Telegram's request address, so that address is never logged either.

## Out of Scope

- Social reminders. They join with `Prepare and schedule reminders`, over the same channel.
- Titles in messages, links, buttons, replies and commands.
- Other channels, several people, other time zones and adjustable quiet hours.

## Known Limits

- Telegram can read these messages. They are not end-to-end encrypted, which is why they hold only numbers and kinds.
- The computer has to be awake and the studio running.
- Correcting a script or drawing before its drafts are saved counts as redone work, so an unsaved draft may be told once more. So may the end of a consent, when its brand was paused and continued in its last three days.
- If Telegram took a message but its answer was lost, the message may come twice.
- The rules for what waits exist on the page and on the server. One shared set of cases tests both, so they cannot drift apart.

## Acceptance

- With notices off or not set up, no request to Telegram is ever made, except a test the creator sends.
- An example that waits for five minutes sends one message, once, also across a restart and with two processes.
- An example accepted within five minutes sends nothing.
- Three items within half an hour make one message with three counts.
- An item from 23:00 is sent at 08:00, and not at all when it was handled before.
- No title, brand, id or token appears in any message, log or response, checked with marked test data.
- A refused token shows on Review and is not retried. A rate limit waits as long as Telegram asks.
- Every test uses a local stand-in for Telegram. One real message is sent only when the creator asks for it.
- Both stores behave alike, and the page works by keyboard and at 320, 390, 1000 and 1440 px.
