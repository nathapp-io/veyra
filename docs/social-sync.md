# Recent posts and public comments

Leave the switches off for pilots. Use manual history, metric entry and inbox drafts without provider access. No live acceptance has been performed.

## Operator setup

Use a private owner-protected API with PostgreSQL and an encrypted grants file. Review provider permissions, retention, deletion and account access before enabling reads. Set `VEYRA_SOCIAL_SYNC=1` at API startup and reconnect the selected account. Facebook Pages adds `pages_read_user_content` and `pages_manage_engagement` to the existing Page scopes. Instagram professional accounts using Instagram Login add `instagram_business_manage_comments`. Leave `VEYRA_SOCIAL_LIVE` unset for read-only operation. Enabling `VEYRA_SOCIAL_LIVE=yes` also enables the dispatch system. Review pending jobs first.

## What gets stored

Each approved sync checks up to 20 recent posts and up to 20 comments per post through Graph v27.0. This is a bounded snapshot. Older pages, nested replies, attachments and private messages are outside this import. The app keeps post links, text, provider IDs and comment text in the social board. It skips empty comments. Disconnecting stops future reads once the grant is cleared. Existing records remain until separately removed. Provider edits may refresh comment text. Deletion at the provider does not erase local history.

The account and provider post ID or normalized link identify an existing receipt. Counts reflect the last read. Missing likes or comments remain unavailable. Zero is preserved. Record comparable 24-hour and seven-day metrics separately. A rejected read leaves the previous board unchanged. Wait for an in-flight publication on that account to finish before syncing. An unrelated change already present when the server reads the board can be retained. If the board changes during the provider request, refresh and review before syncing again.

## Sending a public reply

Review the destination, comment and saved draft. Each send requires confirmation of the exact text and board version on an open imported thread. The server reserves the reply as an unknown outcome, then rechecks the connection, account pause history, saved reply and comment against local state before sending. A detected change cancels the send and releases that reservation. A pause or disconnect cannot recall a request already submitted. Only a successful response with a reply ID and a persisted receipt closes the conversation automatically. If the connection drops, reload the board and check the native conversation. Verify the reply there before handling any follow-up manually. The app blocks automatic replay and further sends on that thread. After checking the native conversation, use Close after manual review to resolve the item locally. This retains the unknown outcome and never resends. If permission or the saved draft changed before submission, the reply remains editable. Unrelated board activity does not invalidate the reply.

Both operations use `POST /social/sync` with owner authorization, `account`, `version`, `confirmed: true` and `op` set to `sync` or `send`. Send also requires the local conversation `id` and saved `reply`. Reload the board after success.

See Meta's [Page feed](https://developers.facebook.com/docs/graph-api/reference/page/feed/), [object comments](https://developers.facebook.com/docs/graph-api/reference/object/comments/) and [Instagram comment](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-comment/) references. Verify field availability and account-specific permissions with an approved test account before rollout.
