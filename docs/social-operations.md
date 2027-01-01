# Social studio operations

## Local walkthrough

Use the [regular development setup](../README.md). Open /social. Without PostgreSQL this is a temporary demo. Use synthetic examples only. Reminders never contact a provider.

The sidebar, or the bottom bar on a phone, moves between Topics, Archive,
Social studio and Nax-AI on every page. Social sections are grouped by job.

| Group | Sections |
|---|---|
| Overview | Overview |
| Plan | Calendar, Weekly plan, Campaigns, Ideas |
| Create | Posts, Media |
| Engage | Inbox, with the number of open conversations |
| Learn | Analytics, Weekly brief, Experiments |
| Settings | Accounts |

A group opens its first section. The Social URL remembers the
current section and applicable account, status and production filters.

The composer retains one unfinished draft in this page. **Resume unfinished
post** or **Resume unfinished video** names the draft’s brand. Starting a
post for another brand or a different filtered account asks before replacing
the draft. Cancel to keep it. The account filter sets the starting brand.
Check the individual destinations before saving.
Pending video settings stay with each delivery during Calendar and filter
changes. Reopen the preview and watch it through before approval. Deselecting
an account excludes it from the save and keeps its edits available until you
reset, replace the source, change brands, discard or save. Save drafts before
reloading or closing the page. The browser can warn on exit but cannot recover
a closed page. In the AI preview, Escape closes the idle dialog without sending.

In Posts, use **Manage post** to save or discard changes to copy and time.
Approve or discard pending video changes before scheduling. If a reminder
is already scheduled, you can still pause it while editing the post.

1. Create Tech Lab, add two Instagram accounts with different languages and a Facebook Page. Add a second brand and verify that it stays separate.
2. Choose New post. Enter starting copy and a future MYT time before selecting destinations. Save a reusable group. Each selected row takes a copy. Edit each version independently. A linked Post or Video requires an approved current revision. Video can also require an approved companion Post.
3. Schedule reminders. In Calendar, check the date, pause one account, edit a row and reschedule. Pausing clears queued authorizations. Resuming the account leaves paused posts on hold. A submission already in progress may still finish.
4. Use Manage post to record an existing permalink. The receipt is self-reported. Analytics accepts historical links and optional 24-hour and seven-day measurements. Inbox accepts a redacted example and a private reply draft. No model is available in the demo.

## Automatic reminders

Settings → Automatic reminders prepares approved Posts. Each brand has its own agreement: 1 to 6 accounts on X or Facebook, one hour between 8:00 and 21:00 MYT, and 1 to 7 posts a week for each account. It needs PostgreSQL, the social owner key, and a brand profile of the same name at `Draft only`. It ends with that consent.

- Five minutes after a Post is approved, Veyra sends one model request for all chosen accounts. `Not this one` beside the Post stops that. Posts approved before the agreement are never used, and each topic is used once.
- A version whose checks are all fine gets a reminder on the first free day. Every other version is a draft, and its history says why.
- Posts made this way say `Not read yet` until they are marked as read, edited, scheduled by hand, approved for live publishing or recorded as posted.
- A request without a usable answer is listed under `Posts without versions`. It may have been billed, so it is never repeated by itself.
- Review and Telegram tell in numbers what is due, which drafts wait and which Posts have no versions. Telegram tells of a due reminder for 24 hours.
- A reminder never publishes. Live publishing keeps its own approval for each post.
- Apply migration 0028 first. It adds the table `topic_posts`, which backups leave out.

## Ready to post

Each open post has a **Ready to post** line. Open it for the checks: length,
hashtags and mentions, leftover Markdown and placeholders, numbers and links
that the approved source does not have, avoided words, similar posts within 90
days, the source itself, the AI label, image descriptions and captions. The
list describes the saved post, not open edits.

Only **To fix** keeps Veyra from publishing live, and the same checks run again
right before sending. Reminders and posting by hand are never blocked. **Could
not check** is never the same as fine.

A video with Veyra's narration or a generated scene starts with the AI label
on. Switching it off needs a short reason, which stays in the post's history.
For imported media Veyra cannot know, so it asks. When you post by hand, switch
on the setting for AI-made content in the app yourself. Instagram receives the
label with the Reel. If Instagram refuses it, the post is paused and is never
sent without the label. Meta does not say whether this field covers Reels.

## Weekly measurement and content experiments

In **Analytics**, choose a brand or account, a publication week and the 24-hour or seven-day window. Weeks begin Monday at midnight MYT. Each variant uses its recorded publication time. A manually reported link uses the time it was recorded, so import older posts using the actual publication time.

After the window ends, enter the cumulative views and interactions for that exact window. Choose the interaction definition used by the source. Record the opening hook, promotion status and format. Linked revisions supply the format. Optional production cost is in Malaysian ringgit per variant. A blank cost is unknown and zero means no cost. Review the numbers before saving. Each window locks on save and the two windows overlap. Never add their totals together.

Use **Download private report** to keep the selected data, exclusions and calculations as JSON. Protect this file. It includes titles, links, local IDs, account labels and linked source references. The report uses the current planner snapshot. Later imports or measurements can change a future export.

Each comparison uses one account, format, interaction definition and window. The rate is interactions per 100 views, calculated separately for each post before taking the median. Paid or unknown promotion, zero views, missing data, legacy entries without attribution and unknown formats or definitions are excluded. Other and unknown hooks still count in the group median. Question and statement openings each need three comparable posts and different medians before the local report proposes a test. This threshold is a heuristic. Validate the idea on later posts. No model or publishing access is needed.

## Weekly editorial brief

Choose **Social studio → Weekly brief**, filter by brand or account, then select a Monday and a 24-hour or seven-day window. The current week opens by default. Next week gives a provisional preview. The brief is calculated locally when you open it. It does not run on a schedule.

Each account has its own brand and language. The brief compares organic question and statement openings within that account, format, interaction definition and measurement window. It looks back four publication weeks in MYT and uses only measurements saved before the selected Monday. Expand **Excluded posts** for the counts. Historical backfills entered after the cutoff cannot revise that week’s recommendation.

Each opening needs at least three qualifying posts. The two cards show the median interactions per 100 views and the observed range. A linked example is the post nearest the median among those with a permalink. Opening a link visits the provider. No experiment is proposed if the medians agree at two decimal places or if removing any single post could erase or reverse the lead. This sensitivity check is a heuristic. It cannot establish a causal effect.

For videos, enter **Video completion (%)** in Analytics only when the provider reports the percentage of views reaching the end during that window. Leave it blank if unavailable. Zero means a measured zero. Each opening needs three completion measurements for a median. The brief calls out a trade-off if the opening with higher interactions has lower completion.

**Preview AI brief** opens an editable request limited to the platform, format, metric definition, window and grouped statistics. The generated request omits private labels, identifiers, links, captions and review outcomes. Review edits before choosing **Send to model**. This requires a configured model and persistent installation. The local experiment and review work offline.

The selected week is reserved for review. After its last measurement window closes, reopen that week to see whether the direction repeated, reversed or remained uncertain. Missing or sparse results remain unscored. This is an observational comparison and cannot tell whether a creator actually ran the proposed experiment.

## Topic ideas

Open **Social studio → Ideas**. Choose a destination, subject and target audience. **Generate five locally** saves five English templates immediately. They give a starting point for research. Production estimates are in minutes and include no automatic charges.

For custom suggestions, choose **Preview AI request** with a configured model. The preview includes the subject, audience, platform and account language. When available, you can explicitly add one opening experiment from this account’s current weekly brief. Changing destination clears that choice. Library titles, handles, post text and inbox content stay out of the generated prompt. Review the actual text, including anything you added, before choosing **Send to model**. The response is temporary until you choose **Save five for review**. Inspect or correct the JSON if it fails validation. Save before switching tabs or filters.

Each batch has five distinct titles. Review the rationale, audience, production estimate, format and sources to check. Edits retain the original saved suggestion. The **Idea status** filter shows pending, accepted, rejected or edited records. Edited records can also be accepted or rejected. Acceptance and rejection are final for that suggestion.

Veyra checks active and archived library titles locally. Matching titles after Unicode normalization, case folding and punctuation or whitespace cleanup block acceptance. Similar titles trigger a warning when both have at least three distinct words and share at least 80% of the larger word set. Check the linked topic before proceeding. This heuristic can miss paraphrases and languages without spaces. Refresh after changes in another tab.

**Accept as draft** creates a topic in the shared Studio library. Confirm the title and format and choose a style for video. The shared library is accessible to other users of the local Studio. Only the title, format and applicable style transfer. Research starts empty. Source suggestions stay in Ideas as text until you check them independently. Use **Open topic to verify sources** to begin research. Acceptance never schedules, publishes or runs the production worker.

The social backup includes suggestion history. Accepted topics are in the separate topic backup. Restore matching snapshots to preserve links. Restoring a decision never creates another topic.

## Experiments

1. In **Social studio → Experiments**, choose one account and format. Compare a question with a statement at the same MYT hour, or compare two MYT hours with the same opening style. Keep topics and production quality comparable.
2. Choose views, interactions per 100 views (specify which interactions count), or video completion percentage. Lock the baseline, outcome, 24-hour or seven-day window and target of 3–12 pairs before collecting data. Start a new plan to change these choices.
3. Assign two existing future reminders per pair before delivery approval. For example, compare a question on Monday at 10 am with a statement on Wednesday at 10 am. Schedule the next pair after both. A reminder can belong to only one pair. The experiment rejects repeated normalized copy within the plan. Registration leaves scheduling, approval and publishing unchanged.
4. Record each receipt during its assigned date and hour. A manual receipt uses the time you report it. In Analytics, follow the assignment label and record organic measurements with the actual format and opening after the chosen window. Changed copy, missed hours, paid promotion and incompatible measurements invalidate comparisons. Zero views count for views but cannot support a rate.
5. Record confounders such as a promotion or outage against the affected pair. Notes are permanent. Stopping early records a reason and leaves reminders intact.

The report shows median outcomes and the median of the paired differences (test minus baseline). Missing receipts or readings normally leave the result **Collecting**. A direction appears only when every planned pair agrees strictly after rounding differences to two decimal places. Ties, mixed results, invalid pairs, confounders and early stops yield **Inconclusive**. This is a descriptive rule. Differences in creative content, audience or events can still explain the outcome.

## Weekly plan

1. Save drafts in Social studio. Select one brand or account and open **Weekly plan**. Paused accounts, stale sources, experiment assignments, imports and drafts with dispatch records are excluded. Check unsaved changes separately.
2. Choose a future Monday in MYT. Set the remaining production budget after other commitments and a weekly limit of 1–7 posts per account. Enter the additional MYR cost for each draft to include. Zero means free. A blank estimate skips the draft. These estimates are independent of provider billing.
3. **Generate week** rotates through accounts, reserving scheduled and recorded posts against the limit and leaving their days alone. It tries Monday, Thursday and Saturday first, then fills gaps. It takes the first affordable eligible draft per turn. Review any existing excess manually.
4. **Lock** holds a slot through regeneration. **Dismiss** removes a suggestion and tries the next eligible draft. **Undo** reverses lock and dismissal decisions made since generation. Changing weeks clears dismissals and requires unlocking first. If locked slots exceed new limits, the previous preview stays visible until you resolve the conflict.
5. **Download proposal** saves a private text copy with account labels, titles, estimates and MYT times. The preview lives in the current page and resets on filter changes, saved board changes or reload. Use Posts to review each draft, check for duplicate copy and set reminders manually. Discarding a preview leaves all existing posts alone.

For ranking, the previous four publication weeks feed the weekly brief for that account and format. A clear opening preference without a measured completion trade-off gets priority. The first sentence's punctuation estimates the opening style. Drafts without a source default to Post. Matching completed timing experiments can override the default hour when their directional results agree. Both signals use organic 24-hour all-interaction rates per 100 views. Treat the results as suggestions.

### Evaluate assisted planning

Filter to one account and open **Compare two completed weeks**. Pick two comparable MYT weeks, one planned manually and one with assistance. Allow 24 hours after each week ends. Record total planning minutes and the number of corrections using the same counting rule for each. Choose a format and a consistent definition of meaningful engagement.

The comparison shows included posts against all recorded posts, minutes saved, change in corrections, total production cost in sen divided by total interactions, and mean video completion across included videos. Only matching organic 24-hour snapshots with views qualify. Missing costs or completion data suppress their respective comparisons. Zero interactions make unit cost unavailable. The operator identifies the planning method for each week. Mixed weeks, missing readings, changes in audience or different workloads can distort results. If quality falls, discard proposals and continue manually in Posts and Calendar.

## Persistent installation

Stop the API and take a PostgreSQL backup before upgrading. Apply migrations through 0023 with `bun run db:migrate` in `apps/api` before starting the updated API. Migration 0023 adds SocialExperiment records for plans, assignments and notes. Migration 0022 adds the SocialIdea table and its account index. Migration 0021 runs in a transaction, copies the planner into separate tables and removes the old document column. Use a matching application build. Restore the pre-upgrade backup before reverting to an older build. Supply VEYRA_SOCIAL_OWNER_KEY through a private environment outside Git. Use 32–256 printable non-space ASCII characters generated by a password manager. The browser keeps the entered key in page memory. The key protects the social endpoints only. Keep both processes on loopback. Other Studio routes still lack authentication. Do not expose the app to the internet.

Brands, accounts, groups, ideas, experiments, posts, measurements, history, conversations and charges have separate PostgreSQL records. The API assembles one consistent snapshot for the studio. Changes to separate drafts can merge. Competing edits to the same record require a refresh. Operations that depend on the whole schedule or budget still require a current snapshot. Unsaved delivery edits survive filters, tab changes and unrelated saves in the open page. If a saved post changes while a draft is open, compare both versions. Choose Use saved version to discard your edits or Keep my edits to review and save them. Reloading the entire page discards local drafts. The existing portable topic archive excludes this planner, grants and receipts. Back up PostgreSQL separately. Before restore stop the API, disable live and sync switches, use a fresh grant vault, pause all pending live rows and verify remote outcomes. Never roll the database and grant vault back together. The independent vault records attempted delivery steps. Reconnecting issues a new grant generation, invalidating earlier live approvals.

## External features

- [Connect eligible accounts](social-grants.md) only after separate approval. The login callback uses a separately controlled HTTPS landing page. Renewal is off by default. After approval, set `VEYRA_SOCIAL_RENEW=1` and reconnect eligible X and Instagram accounts. Facebook Pages still require reconnection. This switch permits outbound token exchanges even when live publishing is off.
- [Sync recent Meta activity](social-sync.md) only with the additional scopes. Define retention and deletion procedures before collecting customer data. Direct messages are manual. Check native apps for edits, removals and uncertain outcomes.
- For AI assistance configure the existing model connection. Review the exact prompt before sending. Suggested copy, performance experiments and replies remain text to review. Performance prompts use up to 50 comparable organic rows for one account, format, interaction definition and window with a three-row minimum. The prompt excludes account names. Redact all private information from message drafts.
- For [X](https://docs.x.com/x-api/getting-started/pricing), VEYRA_X_MONTHLY_MILLIUSD sets an estimated UTC-month posting budget in thousandths of a US dollar. Zero by default. Each attempted ordinary post reserves 15, or 200 with a detected URL. Reservations include retries. Connecting X may incur separate identity lookup costs. Set provider-side billing controls too. The local text similarity check is heuristic. Review [automation rules](https://help.x.com/en/rules-and-policies/x-automation) before using multiple accounts.
- [TikTok](https://developers.tiktok.com/docs/en/content-sharing-guidelines) stays manual. Save the caption, export the approved video in Topics, check identity, privacy, disclosures and rights in TikTok and record the resulting link. No automated upload or Direct Post.

## Live release checklist

Leave VEYRA_SOCIAL_LIVE unset during all pilots. Enabling it with the value yes starts a ten-second polling loop in the API process and permits separately confirmed public replies. Run a single always-on instance. Inspect pending approvals before startup. A reminder alone never queues a send. Set a future reminder, then review and explicitly approve each live row individually. Confirm the actual native ID, copy and MYT time. Only renewable connections can schedule beyond the current token lifetime. Every send still requires a valid grant at delivery.

Facebook Pages and X support text from approved Post sources. Instagram supports an approved Video with an exportable cut. Set VEYRA_REEL_ORIGIN to an operator-controlled HTTPS media origin without trailing slash. Supply the immutable public URL in the form `https://media.example/<lowercase SHA-256 of approved MP4>.mp4`. The scheduler checks the path against the current export. The media host must enforce immutable content at that path. Veyra neither hosts nor downloads the remote file. Never make private pilot assets accessible. Verify the actual hosted content and rights before approval.

Review History for outcomes. Refresh to see worker progress. The deadline stays 15 minutes after the originally approved time even during throttling or Reel processing. A retry beyond that deadline, expired grant, stale source, spending limit or permission error puts the job on hold. Definitive throttling and temporary processing reads get bounded retries. Uncertain writes stay blocked. Check provider history before recording an existing link. If sync already imported that post, choose Manage post, select the matching receipt on the same account and confirm the merge. The original plan keeps its ID, history and linked revision. Metrics and conversations from the imported row transfer to it. Do not duplicate an uncertain row as a retry. To stop further automatic work disable the live flag and restart the process. A provider may still finish a submitted request.

## Scheduler checks

Expand **Scheduler** in a PostgreSQL studio. The page checks the owner-protected `GET /social/health` every 30 seconds. Times are MYT. Refresh the planner when its version changes. The panel shows worker status, consecutive failures, last successful checks and connection expiry. Publishing checks run every ten seconds when enabled. Renewal checks run every minute when enabled. A cycle still running after three intervals can indicate a stalled worker. Status resets on API restart. If the API goes down, the open page reports an unavailable check. There are no external alerts.

Review overdue reminders and missed delivery windows against the provider before rescheduling. Check paused rows in History for the reason. Investigate failed workers and unavailable credentials before retrying. Reconnect expired accounts as needed. Never resend an uncertain delivery based only on the dashboard.

## Portable social recovery

Run from `apps/api` after building. Supply `VEYRA_SOCIAL_OWNER_KEY` privately to both the API and CLI for create and restore. The CLI uses the loopback API. Verification works offline without credentials. Keep the original vault configured at export so account bindings can be captured. A synced conversation needs a known provider identity. Stop edits and disable publishing, renewal and sync while taking matching topic and social backups. These are separate snapshots.

```sh
bun run backup social create /private/path/social.json
bun run backup social verify /private/path/social.json
```

The social file contains private posts, inbox content, measurements, account identifiers and charge history. It excludes provider credentials, dispatch authorizations and upload handles. The JSON file is plaintext, created with owner-only permissions, and limited to 16 MiB. Protect it on encrypted storage. The checksum detects accidental damage. Restore only trusted files. Use a PostgreSQL backup for larger installations.

Restore topic data first if applicable. Use a migrated, empty social planner with a fresh vault and a single API process. Leave `VEYRA_SOCIAL_LIVE`, `VEYRA_SOCIAL_SYNC` and `VEYRA_SOCIAL_RENEW` unset. Run the following once.

```sh
bun run backup social restore /private/path/social.json
```

Recovery assigns fresh local account IDs, remaps groups, posts and conversations, pauses accounts and schedules, and keeps interrupted submissions uncertain. Check receipts and replies against provider history, including activity since the archive. Verify source revisions, reconnect only to the original identities, and review each schedule before reapproval. Restoring never grants permission to publish.

## Verification

Run the repository lint, type checks, build and ordinary tests. Additional checks after building use a disposable migrated database with a name ending in _test. Run `node apps/api/test/social-database.mjs` once on an empty planner and `node apps/api/test/social-owner.mjs` for access and model consent. Both use VEYRA_DATABASE_URL. The latter supplies an in-process model double. For a separate migration test, run `node apps/api/test/social-upgrade.mjs seed` on an empty disposable installation at 0020, apply 0021 through 0023, then run `node apps/api/test/social-upgrade.mjs` to verify the converted records and simultaneous writers.

Run `node --test apps/web/test/social-browser.test.mjs` for the local walkthrough. For the archive drill, use a fresh loopback PostgreSQL database ending in `_test`. Migrate both the default schema and a second schema with `?schema=recovery`. Set VEYRA_DATABASE_URL to the default URL without query parameters and run `node apps/api/test/social-recovery.mjs`. This writes synthetic records to both schemas.

Provider acceptance requires operator-selected test identities, grants, permitted source material and explicit approval for each write. Record grant renewal, revocation, actual provider IDs, delivery, spend and reconciliation outcomes in the private deployment log. Never copy callback URLs, tokens or personal content into tracked files.

## Social workspace

Open **Overview** to see drafts, due reminders, upcoming posts and unresolved conversations. Filter by brand or account. The health list flags paused accounts and posts requiring review. Expand Scheduler for actual connection and worker status. Performance totals sum reported organic 24-hour views across dates and may mix networks and definitions. Use Analytics for comparison.

1. Choose **New post** or begin in **Media**. Choose an active topic, select an existing original or import a PNG, JPEG or MP4 up to 10 MiB with a rights statement and permission. Choose **Create post with media**. A linked revision must come from the same topic. One attachment applies to all variants. These posts are manual only. Download the original under the post’s attached media. Keep the topic backup alongside the social archive, which contains references only.
2. Enter starting copy and a default MYT time before selecting accounts. Each selected account gets its own editable caption and time. Previews approximate the layout. Verify cropping and final platform rules when posting. On a phone choose **Show preview**. **Improve** on each account adapts the caption or suggests hashtags. Model suggestions, including the weekly plan, require reviewing the editable prompt and choosing **Send to model**. **Use this** puts an improved caption in that account’s editor without saving it. **Write versions with AI** asks once for a version for each of up to six chosen accounts, in its language and with the brand profile of the same name. Review the exact request before sending. Each version waits below its caption until you use or dismiss it, and **Undo** brings the earlier caption back until you edit it. Length, number, link and word warnings are hints and never block saving. Have someone who reads the language check Malay and Chinese wording. Correct an account’s language in **Settings**. Saved captions stay as they are. The weekly request starts with aggregate counts only. The local weekly planner works without a model.
3. Optionally enter a campaign name. **Campaigns** groups posts by name within one brand. Assign or rename by selecting posts and entering the desired name. Clear the name and confirm to remove memberships. Use **View campaign posts** to see the group. Campaign labels leave schedules unchanged.
4. In **Calendar**, drag to a day or activate a post by keyboard or touch. Adjust the proposed date and time, then choose **Confirm move**. Drafts remain drafts and reminders stay scheduled. Save or discard pending edits first. Live approvals, experiment assignments, paused accounts and stale sources block moves. The weekly grid uses MYT. The list below covers all matching dates.

## Owner campaign workflow

In **Campaigns**, select a brand and check the global account filter. The owner board persists submitted changes in PostgreSQL when configured. Temporary planner data resets on restart. Demo Mode remains separate.

- **Schedule multiple posts** accepts 1–31 standalone captions, up to 50 active accounts and 500 deliveries. Enter one caption per line, choose a future MYT time and repeat interval, then expand any row to customize destination copy. Editing the original list resets overrides. Use distinct X variants and review the confirmation. A conflict rejects the full batch. Save drafts or schedule manual reminders. For approved sources or media, use New post.
- **Campaign reports** compares two campaigns within the same brand and account scope over the first 24 hours or seven days. The progress indicator separates saved measurements, completed windows awaiting entry and windows still collecting. Enter measurements in Analytics. The next time shown is MYT. Reports group comparable organic results by account, format and interaction definition.
- **Export campaign CSV** saves one account summary per participating destination and additional rows for comparable organic groups. Only summary rows carry delivery counts. Retry-eligible posts are a subset of paused posts. This private export contains account names, campaign names and metrics. Captions and post links stay out of the file.
- **Posts → Failed · retry available** shows newly flagged provider failures and exhausted retries. Confirm the failure on the network before scheduling. Select one per active account within a brand, up to 50, choose a future time and confirm **Retry selected**. Conflicts, stale sources, paused accounts and experiment assignments block this action. A retry creates a manual reminder. Review live publishing separately for each eligible post. Uncertain outcomes require reconciliation. Earlier paused posts have no failure flag and require individual review.

Campaigns and retry eligibility use the existing social post JSON record. No extra schema migration is needed. Upgrade restore tools before importing archives with the new retry field. Live controls remain disabled on the offline stage.
