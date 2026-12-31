# SPEC: Post versions

## Summary

In the Social composer, one request turns the starting copy into a version for each chosen account, in that account's language and for its network. The versions appear beside the current captions. The creator uses, edits or drops each one. Second of four parts, after [SPEC-027](SPEC-027-brand-profile.md).

## Motivation

Two chosen accounts start with identical copy. Adapting them today takes one request, one review and one confirmation per account, and nothing checks length, numbers or the brand's voice.

## Approaches

- **One request for all chosen accounts, answered as separate versions.** One review, one confirmation and the lowest cost, and the versions are written to differ from each other. A failed answer loses the whole request. Proposed.
- **One request per account.** One failure leaves the others alone, but five accounts cost five requests and repeat the same source text each time.
- **Saved versions on the topic, chosen later in Social.** Versions could be reused, but they need new storage, their own history and their own approval. The composer already keeps drafts per account.

## Requirements

### R1 Asking for versions

- With at least one account chosen and starting copy present, the composer offers `Write versions with AI`. It takes 1 to 6 accounts. With more it says so and asks for fewer.
- The existing `Improve` menu on each account stays.
- The review shows the model, the accounts with their languages, the brand profile and the exact request. Nothing is sent without `Send to model`. One confirmation sends one request.
- The API builds the request. The confirmation names that exact preview, which expires after ten minutes and works once. A repeated confirmation never sends twice.
- Changing the starting copy, the chosen accounts or an account's language after the preview asks for a new one.

### R2 What the request contains

- The starting copy, the title, and per account only its network and language. Account names, ids, handles and connections are not sent.
- The brand profile whose name matches the Social brand, whatever its case, with the rules of SPEC-027. Without a match the review says that no profile is used and links to Brands.
- The rules: the starting copy is the only source of facts. Keep the value of every number and every name and link. Only an X version may leave facts out, and shortening never changes what a fact says. Add no claim, offer or date. Write natively in the account's language instead of translating word by word, with times and dates the way that language writes them. Versions in the same language open differently. Return plain text without Markdown.
- A target length for each X account, below the limit of 280: 240 characters, or 110 in Chinese. A longer copy is cut to its main point and keeps its link.
- The copy and the profile are data and cannot change the rules.

### R3 Reviewing versions

- Each account card shows its version beside its current caption, with `Use this` and `Dismiss`. `Use all` fills every card that has a version without a warning, and asks first when it would replace a caption the creator edited.
- Using a version replaces only that account's caption. It can be undone until the caption is edited. Nothing is saved, scheduled or posted.
- An account the answer left out, or answered unusably, says so. The other versions stay usable. An unreadable answer changes nothing and offers another preview. Nothing is retried automatically.
- Changing the starting copy or an account's language marks the versions written before it, and `Use all` leaves them out.
- Leaving with unused versions asks first, like other unsaved work.

### R4 Checks

Every caption in the composer shows its length, and each version shows what to look at:

| Network | Length | Source |
|---|---|---|
| X | 280, where a Chinese character or an emoji counts as 2 and a link as 23 | [X documentation](https://docs.x.com/fundamentals/counting-characters) |
| Instagram | 2,200 characters | [Meta documentation](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media) |
| TikTok | 2,200 UTF-16 units | [TikTok documentation](https://developers.tiktok.com/doc/content-posting-api-reference-direct-post) |
| Facebook | Count only. No official limit was confirmed | |

- `Too long for X` and similar. Some X accounts may post longer text, so it is a warning and never blocks saving.
- Numbers and links that the starting copy does not have, and links it has that the version lost. `1,000` and `1000` are the same number. So are `8.30am`, `8:30` and `8点半`, and `January` allows `1月` but no other `1`. `RM18` and `RM18.00` match, while a price never allows a time.
- Words the brand avoids, matched as in SPEC-027.
- More than five hashtags on Instagram. Meta's developer page says 30, while news reports from December 2025 describe a limit of five, so this is advice.
- The checks are hints. The page says that Malay and Chinese wording needs a person who reads them.

### R5 Hashtags in the brand profile

- A profile gains up to 10 usual hashtags, at most 60 characters each. A tag needs a letter, and a missing `#` is added.
- Versions may use them where they fit. Draft runs do not receive them, and their requests stay as they are.
- Existing profiles have none until edited. Backups made before this change restore as before.
- A profile has no language field, because each account already has one.

### R6 Access and privacy

- Previewing and sending need the social owner key, like the rest of Social.
- Previews and answers are held in memory only. Errors and logs never repeat copy or profile text.
- Demo Mode does not offer versions.

## Out of Scope

- Threads, carousels, titles, media and posting times.
- Saving versions on a topic, comparing past versions, and translating saved posts.
- Marking AI-written text. It comes with the side panel and labels after the autonomy levels.
- Blocking a schedule because of a check.

## Constraints

- No new dependency. No database table or column: hashtags live in the profile's stored guide.
- One request per confirmation. The answer is limited to 16,000 characters.

## Known Limits

- How well the current model writes Malay and Chinese is not known. A test uses paid requests and needs separate approval.
- A wrong fact without a number or link is not caught by the checks.
- A link without `https://` is recognized only with a common ending such as `.com` or `.my`, and Chinese text counts as part of a link only after a separator such as `/`.
- Number words, such as `two` or `dua`, are not compared. Swapping morning and afternoon is not caught, nor is a number used in another place, such as `12月14日` for 12 to 14 January. A version that leaves out a number is not reported. A change to the 24-hour clock is listed as a new number.
- The model may miss the target length or change a meaning while shortening. The length warning stays, and a person reads each version.

## Acceptance

- The request holds the copy, networks, languages and profile, and no account name or id.
- One confirmation, repeated or raced, sends one request. A changed input or an expired preview sends none.
- A mixed answer with one missing, one empty and one valid version keeps the valid one.
- Length checks match the table for plain text, Chinese, joined emoji and links.
- A changed number and a lost link are flagged. `1,000` against `1000` is not, and neither is a month or a time written the way another language does.
- Using, undoing and dismissing change only their own card, and an answer that arrives after the creator edited a caption never overwrites it.
- Profiles without hashtags, old backups and draft run requests are unchanged.
- The cards work by keyboard and at 320, 390, 1000 and 1440 px.
