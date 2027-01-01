# Veyra

A local studio for planning posts and videos around the same topic. See the [master plan](docs/MASTER-PLAN.md) and [interactive studio UI reference](docs/ui/README.md).

Add a topic, choose Post, Video or Both, and select Color, Simple or Documentary for video. Topics appear newest first. Without `VEYRA_DATABASE_URL`, the demo keeps topics in API memory and resets them when the API process restarts.

Open a topic and choose **Research** to attach an HTTP(S) URL or manual citation. Veyra stores each citation as text without visiting the site. Select a source, add a claim and change its status from Open to Verified or Disputed. Archived topics also accept research. Apply migration `0003_research` before using this feature on an existing PostgreSQL installation.

## Topic pages

Choose **Open** on a topic to see its full page. Use the section links for
Research, Brief, Post, Storyboard, Media, Narration and Preview. The sections
match the chosen format. Copy the address to reopen a particular topic and
section in the same installation. **Outputs** keeps the combined editor and
revision history available.

Active cards show separate Post and Video script states. Choose a status to
open its editor or follow the suggested action. **Needs recheck** takes
precedence over a historical approval. The library gets compact metadata
from `GET /topics/progress` through `/api/topic-progress`. A missing summary
leaves the topic accessible. Downloads still check current eligibility.

Open **Review** for one list of what waits for you across active topics, such as
finished drafts to read, posts to review and stopped runs. Each row opens the
place where that decision is made. **Skip for now** sets a row aside in this
browser until something about it changes.

A finished draft run is saved from its own page. **Check the evidence** lists
every quote the drafts cite. Open each source, tick the quotes you found there,
then choose **Save checked drafts**. Veyra records them as verified claims,
confirms the brief and saves the drafts together, without another AI request.

Veyra can also start drafts by itself. On **Brands**, choose **Set up** under
automatic work, read what is sent and agree to a daily limit and a last day.
Then choose **Let Veyra draft this** on a topic of that brand. Veyra prepares
the evidence and an example, and waits for you on **Review**. It never checks a
source, saves, approves or publishes. **Stop all automatic work** turns every
brand off. Set a cost limit in your AI gateway or at the provider first, because
Veyra limits drafts and requests, not money. Apply migration `0026_draft_only`
on an existing PostgreSQL installation.

Veyra can write to you on Telegram when an example, a draft or a cut starts to
wait, or when automatic work stops. Messages hold numbers and kinds, never a
title or text. Create a bot with **@BotFather**, send it any message from your
own account, and read the number of that chat once:

```sh
read -rs VEYRA_TELEGRAM_BOT_TOKEN && export VEYRA_TELEGRAM_BOT_TOKEN
printf 'url = "https://api.telegram.org/bot%s/getUpdates"\n' "$VEYRA_TELEGRAM_BOT_TOKEN" | curl -s -K -
```

Set that `chat` `id` as `VEYRA_TELEGRAM_CHAT_ID` beside the token for the API,
restart it, and choose **Turn on** under **Telegram** on **Review**. Only a
private chat with one person is accepted. Keep the token out of Git and logs.
Apply migration `0027_telegram_notices` on an existing PostgreSQL installation.

**Production tools** appears on each active topic card and near the page title. It
checks the saved inputs without starting a worker job or contacting a model.
For a saved storyboard, play the silent timing preview, generate a caption
file or script, or open the narration and rendering controls. The direct
Narration section starts with all five scenes selected. Jobs still require a
running worker. The timing preview uses script text and placeholder timing,
without footage or audio. The caption file is a draft from the saved script.
Approved cut downloads stay in Preview.

AI post suggestions require a configured provider and an eligible brief.
Production tools reports when the writing model is unavailable. Automatic research,
scripting and end-to-end production are not available yet.

## Run locally

Use Node.js 24 and Bun 1.4.5. Run `bun run type-check` to check the API, web app and contracts with the root TypeScript 7 compiler. The API keeps TypeScript 5.9 locally because Nest CLI build and watch require its compiler API.

```sh
bun install --frozen-lockfile
bunx playwright install chromium
bun run dev
```

Before running the web workspace tests directly, install Chromium (above) and build the app first because the browser tests launch the built Next app:

```sh
cd apps/web
bun run build
bun run test
```

Open [the studio](http://127.0.0.1:3000). Both servers bind to loopback. The web app forwards `/api/topics` to `http://127.0.0.1:8080/topics`. Check API availability at [liveness](http://127.0.0.1:8080/liveness).

There is no authentication yet. Keep both services local and use synthetic content. Both answer only requests addressed to `127.0.0.1`, `localhost` or `[::1]`, on any port, and refuse any other host name with 403. The default demo needs no account, model key, database or Redis instance. Without `VEYRA_DATABASE_URL`, the API keeps topics in memory and clears them on restart.

[docker-compose.yml](docker-compose.yml) defines both local databases. Their names and ports are fixed, so every checkout uses the same two containers.

| Container | Purpose | Start | Stop |
| --- | --- | --- | --- |
| `veyra-dev`, port 55432 | The studio's topics, kept in the volume `veyra-dev-data` | `bun run db:up` | `bun run db:down` |
| `veyra-test`, port 55499 | Throwaway data for `test:db`, in memory | `bun run test:db:up` | `bun run test:db:down` |

Neither starts by itself. Stopping the tests never touches the studio, and no Compose command removes the data volume. Set `VEYRA_DEV_DB_PASSWORD` before the first start to choose another password. An existing database keeps the password it has.

For durable topics, provide a synthetic PostgreSQL URL and apply the versioned migration explicitly before starting the API. For example:

```sh
bun run db:up
export VEYRA_DATABASE_URL='postgresql://veyra:synthetic-password@127.0.0.1:55432/veyra_dev'
cd apps/api
bun run db:migrate
```

The root Turbo tasks filter shell-provided environment variables, so run the API and web workspace commands directly (not through root Turbo) in separate terminals:

```sh
cd apps/api
export VEYRA_DATABASE_URL='postgresql://veyra:synthetic-password@127.0.0.1:55432/veyra_dev'
bun run dev
```

```sh
cd apps/web
bun run dev
```

Keep `VEYRA_DATABASE_URL` exported in the API terminal. The application does not migrate automatically on startup.

In database mode, [TopicStorageModule](apps/api/src/modules/topics/topic-storage.module.ts) registers Nathapp Prisma. Its [repository](apps/api/src/modules/topics/prisma-topic.repository.ts) uses the shared transaction manager for inserts and ordered reads. The [driver configuration](apps/api/src/config/prisma.ts) validates the URL and removes error details before Prisma debug logging. Startup checks the migrated topics table and fails if it cannot be read. Only an absent URL selects the in-memory repository.

## Narration

Use [the optional local worker](apps/worker/README.md#narration) to audition a saved beat or the complete script. Apply migrations through 0016 before using this version with PostgreSQL.

## Backup and restore

Build the API before using its backup command. From `apps/api`, create an archive, check an archive without contacting the API, or restore one through the loopback API:

```sh
cd apps/api
bun run build
bun run backup create ./veyra.veyra-backup
bun run backup verify ./veyra.veyra-backup
bun run backup restore ./veyra.veyra-backup
```

Create and restore require the API to be running. Restore requires a running API whose installation holds no topic and no brand; it never merges with or replaces existing data. For PostgreSQL, apply the versioned migrations before starting the API and restoring. The command sends the archive through the API; it does not access the database directly.

The archive is not encrypted. It holds every private media byte in the installation, so protect the file as sensitive data and store it somewhere access-controlled. A job that was running at backup time comes back as interrupted (with its last progress); queued and finished work retain their state.

## Workspace

| Path                       | Role                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------- |
| apps/web                   | Next.js topic studio                                                                  |
| apps/api                   | NestJS and Fastify with Nathapp bootstrap, logging, validation and response envelopes |
| apps/worker                | Optional local media worker                                                           |
| packages/contracts        | Shared TypeScript request and response contracts                                      |
| packages/typescript-config | Compiler settings for apps and packages                                               |
| packages/oxlint-config     | Shared lint rules                                                                     |

Bun installs workspace dependencies and runs Turborepo scripts. Node runs the compiled API. Nathapp platform's event bus delivers `topic.created` locally with the topic ID. The queue bridge is disabled. Events are transient.

The topic form never calls a model. Publishing remains future work.

## AI provider

The API uses Nax-AI only for provider and model pairs listed on its host. Set them in the API terminal. AI Studio uses the first pair.

```sh
export VEYRA_AI_PAIRS='[{"provider":"opencode-go","modelId":"deepseek-v4.1-flash"}]'
```

By default Nax-AI reads the provider's own key from the environment. To use a gateway that speaks the provider's API instead, give its address and a file holding only the gateway key:

```sh
export VEYRA_AI_GATEWAY_URL='http://127.0.0.1:8060/p/opencode-go/zen/go/v1'
export VEYRA_AI_GATEWAY_KEY_FILE="$HOME/.config/veyra/gateway.key"
```

The address is `<gateway>/p/<provider>`, plus any path the gateway needs before the model's API path, such as `/chat/completions`. The example is for a gateway that sends `opencode-go` to `https://opencode.ai`. It serves one provider, so list only models of that provider that share an API format. Plain HTTP is accepted only for this machine. Redirects are refused. A gateway problem fails the request and never falls back to the provider.

## Checks

```sh
bun run lint
bun run type-check
bun run test
bun run build
```

The API tests use Fastify injection. They cover validation, style selection, list order and event delivery without external services. The ordinary `bun run test` suite remains database-free.

The API's dedicated `test:db` suite requires a disposable PostgreSQL database supplied through `VEYRA_TEST_DATABASE_URL`. It runs after the API build; CI applies `db:migrate` first. Keep this test-only URL separate from the application's `VEYRA_DATABASE_URL`.

```sh
bun run test:db:up
cd apps/api
bun run build
export VEYRA_TEST_DATABASE_URL='postgresql://veyra:veyra_test@127.0.0.1:55499/veyra_test'
VEYRA_DATABASE_URL="$VEYRA_TEST_DATABASE_URL" bun run db:migrate
bun run test:db
cd ../.. && bun run test:db:down
```

## License

A license has yet to be selected.

## Social studio

Choose **Create AI video** to connect a campaign to guided production. [AI video in Social Studio](docs/social-video.md) covers scene generation, approval, per-account rendering and delivery limits.

Open **Social studio** from the library, or **Social → Plan social posts** from a topic. Try [Demo Mode](docs/social-demo.md) without credentials or a provider account. Use [isolated staging](docs/social-stage.md) to exercise a synthetic multi-account board. See the [Social Studio roadmap](docs/SOCIAL-PLAN.md) and [operating guide](docs/social-operations.md). Use [Overview, Calendar, Campaigns and Media](docs/social-operations.md#social-workspace) for the multi-account workflow. Demo Mode saves simulated activity in your browser. The temporary planner resets on server restart. The [Ideas tab](docs/social-operations.md#topic-ideas) creates five suggestions for review and lets you accept an unverified topic draft. The [Experiments tab](docs/social-operations.md#experiments) compares opening styles or posting hours across paired posts. [Weekly plan](docs/social-operations.md#weekly-plan) proposes a calendar from saved drafts under an estimated MYR budget. PostgreSQL use requires migration 0023 and an owner key for the social routes. Connections, token renewal, live publication and provider sync are separate opt-ins. Use the [owner-only social archive](docs/social-operations.md#portable-social-recovery) alongside the topic backup. The rest of Studio remains loopback-only and unauthenticated.
