# Connecting social accounts

Keep the demo offline. A live authorization requires operator approval and an eligible provider app. These steps use a single private Studio API process on Node 24. The delivery worker shares only the grant file and its key. Keep the API and Studio on loopback. Never expose either as an OAuth callback.

## Configuration

- Configure PostgreSQL with VEYRA_DATABASE_URL and apply migrations. Set VEYRA_SOCIAL_OWNER_KEY to a random 32–256 character printable ASCII secret without spaces.
- Set VEYRA_SOCIAL_GRANTS_FILE to an absolute SQLite file path inside a dedicated private directory (0700) outside the repository, media, web roots and portable backups. The API creates a 0600 file. Each installation needs a separate file. Set VEYRA_SOCIAL_GRANTS_KEY to a separate 32-byte random key encoded as 64 hex characters, supplied through the service secret manager. Keep it out of the database. Tokens use AES-256-GCM bound to account, network, identity and expiry. The local file also stores those metadata fields in clear text.
- Configure only approved providers. Append CLIENT_ID, CLIENT_SECRET and REDIRECT_URI to each applicable prefix below. Use distinct, exact HTTPS redirect URIs without query strings or fragments. Register each URI with that provider. Use an operator-controlled blank landing page with no query logging, analytics, scripts, referrers, redirects or third-party content. The redirected URL contains a temporary credential. Keep it out of logs, screenshots, browser sync and shared clipboard history.

| Prefix | App and scopes |
| --- | --- |
| VEYRA_SOCIAL_FACEBOOK_ | [Facebook Login for Pages](https://www.postman.com/meta/facebook/documentation/r56bjfd/facebook-api) with pages_show_list, pages_read_engagement and pages_manage_posts. Only Pages with a content creation task are offered. |
| VEYRA_SOCIAL_INSTAGRAM_ | [Instagram Login](https://www.postman.com/meta/instagram/documentation/6yqw8pt/instagram-api) with instagram_business_basic and instagram_business_content_publish for professional accounts. |
| VEYRA_SOCIAL_X_ | [X confidential web app](https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code) with S256 PKCE, tweet.read, tweet.write and users.read. The identity lookup may incur a read charge. Check provider billing controls before connecting. |

## Operator procedure

Choose an existing local account. Start authorization, open the returned provider URL in a private browser window and review consent. Immediately paste the resulting full address into Studio. Choose the verified identity by name and numeric ID. Repeat for each Page. No publishing approval follows from connecting.

The owner-authenticated POST /social/grants takes an account ID in account and an operation in op. The web proxy adds /api. Start with start, send redirect to discover, then send one returned nativeId to select. Use status for local connectivity and expiresAt in Unix milliseconds. State is single use. Starting again replaces that account's pending flow. Discovery and selection expire after five minutes or on API restart. The provider may expire a code sooner.

Disconnect removes the local token and retains the permanent identity binding. Revoke provider access separately in the provider's app settings. An already submitted request may still complete. Reconnect the same identity or create a different local account for another identity. Never copy this vault into a restored installation. Stop dispatch before recovery and review pending authorizations before resuming.

## Acceptance still required

Only synthetic offline exchanges have been tested. Verify app access, Graph v27.0 support, actual scopes, token response fields, callback handling, revocation and billing with approved test identities before enabling delivery. No background refresh is requested. Short-lived grants expire locally one minute early, after at most 119 minutes. Reconnect before dispatch. A locally valid grant can still be revoked remotely. TikTok remains manual.
