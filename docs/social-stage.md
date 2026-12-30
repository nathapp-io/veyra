# Offline Social Studio staging

This workspace runs the [staging launcher](../apps/api/test/social-stage.mjs) with a dedicated PostgreSQL container, an isolated Next build and the built API. It uses synthetic data only. Keep it on loopback. The owner key protects social routes only. Other Studio routes still lack authentication.

## Open the stage

For an account-free walkthrough, [open Demo Mode](http://127.0.0.1:51847/social/demo). It uses separate browser-only samples and needs no owner key. See the [demo guide](social-demo.md).

Open [Social Studio](http://127.0.0.1:51847/social) on this machine. Enter the key from the private staging directory's `owner.key` in the owner prompt. Keep the key out of chat and logs. Reloading clears the key from page memory.

- **Sample Garden** has two accounts on each of Instagram, Facebook, X and TikTok. Choose an account under Weekly plan. Set MYR 30 remaining and MYR 12.50 for each of the three drafts. Generate the week to see two proposals totaling MYR 25. Lock one, dismiss the other and undo. The calendar stays unchanged.
- **Sample Kitchen** has one Instagram account and six synthetic video receipts. Filter to that account, open Weekly plan and compare two completed weeks. Choose Video and All interactions. Use 7 December 2026 for manual planning, 14 December for assisted, 30 and 15 minutes respectively and one correction each. Cost falls from 30 to 20 sen per interaction but average completion falls from 65% to 55%. The report should advise returning to manual planning. The numbers exercise the warning and provide no evidence of real savings.

## Run and verify

From the checkout root, use Node 24, installed dependencies, a built API, a local Docker socket and a cached `postgres:17-alpine` image. These examples use the parent workspace's ignored private directory. For another checkout, substitute a dedicated private directory outside the repository.

```sh
node apps/api/test/social-stage.mjs start ../../private/veyra/social-stage
```

The launcher runs in the foreground. It applies migrations to its own database, creates synthetic accounts and drafts on an empty board and starts Next. Wait for Next to report ready. In another terminal use the [mobile browser check](../apps/web/test/social-stage.mjs) with Playwright Chromium or Chrome installed.

```sh
node apps/web/test/social-stage.mjs ../../private/veyra/social-stage
```

Run the check against the original fixtures before editing them. It expects the sample drafts and measurements. The check verifies the real proxy, social owner gate and disabled provider operations. It previews proposals without writing posts.

```sh
node apps/api/test/social-stage.mjs stop ../../private/veyra/social-stage
```

Stop shuts down the web app, API and database. The container and private credentials persist for the next start. If you interrupt the launcher, use stop to stop PostgreSQL too. The container is named `veyra-social-stage`. PostgreSQL, API and web use 127.0.0.1 ports 51845, 51846 and 51847 respectively. Leave these free before starting. The launcher refuses a container belonging to another installation.

This profile omits inherited provider, vault and model settings. Do not enter real customer data, add credentials or expose the stage to a network. Use a separate approved installation for [identity checks](social-grants.md#controlled-identity-check) and [provider sync](social-sync.md). Explicit authorization is required before live reads, public posts or replies.

## Optional campaign storage check

With the stage running, execute `node apps/api/test/social-campaign-stage.mjs ../../private/veyra/social-stage` from the checkout root. This uses PostgreSQL session-local tables based on the migrated social schema. It checks four-network scheduling, rejection of a conflicting batch, failure flags and manual retry reminders. The stage board stays unchanged.
