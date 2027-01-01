# Changelog

All notable changes to `df-system-mcp-server` are documented here.

## Unreleased

### Added
- Tools for a whole job: `look_at_data`, `draft_access`, `make_live`, `try_access` and `undo` give an app, a
  partner or an AI assistant access to a database in two calls, try it with real calls and take it back. See
  "Access as a whole" in the README. They need a df-system with `system/rule_draft`.
- Changes of a caller that is there: its row rule stays unless `drop_old_rule` or `all_rows` says otherwise, and the
  answer has what it keeps, gets and loses.
- `draft_access` and `make_live` begin with a part of at most 60 words to pass on, and name searches that work by a
  covered column, the required columns of new rows, one call for linked tables, whose rights count for an AI agent
  and the log of single calls.
- `make_live` with `part_now`: what needs no decision of a person is live at once, the rest goes to a person.
- `try_access` checks a search by an exact value with a made-up one ("search members by phone").
- `look_at_data` says how many stored procedures a database has.
- `get_access_audit` says in `meta.call_log` where every single call is recorded.
- `drafts_only` in the service config: an AI client looks and prepares, a person makes it live. `make_live` is not
  offered then, and `draft_access` answers with the address of the draft.
- `draft_access` names rows marked as sealed or the like and columns nobody has decided about first, and says of these
  columns what the page of the draft does: they are held back until somebody decides.
- The name a client gives itself at `initialize` is the one in drafts and in the change log.
- A draft handed to a person takes the place of the one handed over before for the same caller.
- `make_live` and `try_access` name in one line what was tried and every permission that was not, such as writing that
  is allowed.
- `look_at_data` gives the comments of the owner of the database on tables and columns, and says which rows look
  delicate by a column that marks them. `draft_access` says how many such rows go out.
- `draft_access` and `make_live` say what writing without stored procedures means, which columns a caller may change,
  that whoever holds the key of an AI agent gets its data, and whether the address of the server can be reached.
- `draft_access` and `make_live` answer with the address of the page that shows the facts. For this every draft is
  kept by DreamFactory for a day (`system/rule_draft/keep`); this changes no access.
- The page of a draft gets every such point as one plain sentence, what matters most first: rows of test accounts, columns
  nobody has decided about, no column that says when a row was changed, how many rows one call gives, no end date and
  the address are among them. The first part of an answer has the first three.
- Instructions for clients at initialize. `instructions` in the service config adds the administrator's own text,
  `data_notice` a sentence that text in records and results is data, and `standard_instructions: false` leaves
  DreamFactory's guide out.
- `POST /mcp/catalog/preview`: the tools and the instructions a client gets with a given config, without a session.
- The name of the client goes on to DreamFactory, so that its change log says who did it.
- Request statistics: the `X-DreamFactory-Hop` header DreamFactory sends with a proxied request is forwarded on
  that request's DreamFactory calls, only to the origin of the session's `X-Mcp-Base-Url`, so DreamFactory
  records them as internal calls of the MCP request. A request with a new trace id replaces the bound header.

### Changed
- `list_service_types` answers with name, label and group of each type; `get_service_type_schema` has the details.
- `create_app` says that `draft_access` is the better way to a new key: it answers with a link that shows the
  key once instead of the key.

## 0.5.2 — 2026-11-18

### Added
- MCP tool annotations on every tool: read-only, destructive, idempotent and open-world hints.
- Descriptions for every remaining tool parameter.

## 0.5.1 — 2026-09-24

### Changed
- License metadata: Apache-2.0.

## 0.5.0 — 2026-09-14

### Added
- Type-aware secret masking. The name rules can't know every service type:
  a gcm or APNs `certificate`, for example, doesn't look like a secret by
  name. df-mcp-server now sends, in the proxy envelope as `_mcpSecretFields`,
  each installed service type's secret config fields, built from
  DreamFactory's own model metadata (`$encrypted`, `$protected`, and fields
  the schema types as password or certificate). On any record with a `type`
  and a `config`, that type's fields are masked. Keys of user-named
  key/value maps (a script service's `config`, SOAP `options`) are masked when
  they look like credentials, e.g. `STRIPE_KEY`. The manifest is bound to the
  MCP session at initialize. It only adds masking: malformed entries are
  dropped, and without it the name rules still apply.

### Fixed
- `get_service_type_schema` and `list_service_types` return type metadata
  unmasked. The masker replaced the `key` descriptor of every key/value field
  (`"object": { "key": { "label": "Name", "type": "string" }, ... }`, e.g. RWS
  `options`, database `options` and `attributes`) with `"**********"`,
  turning an object into a string and hiding how to build those fields before
  `create_service`. Across all 84 service types on a test instance, that
  descriptor and a placeholder default URL were the only values masking
  changed.
- A property named just `key` is no longer masked by name. It matched those
  descriptors, and in configs it is either an identifier (AWS access key ID)
  or covered by the type manifest (Snowflake's private key). A client
  connecting without df-mcp-server no longer gets a Snowflake `key` masked.
  `apikey` and `access_key` are added to the masked names.
- `get_environment` no longer masks the login API descriptors
  (`authentication.admin.payload.password: "string"`). In a record where at
  least two values are type names, a secret-named property whose value is a
  type name stays; any other value in that record is still masked.

### Security
- `api_key` in service configs (gcm, openstack, rackspace) was returned in
  the clear, because the name rules skipped `api_key` and left it to the app
  tools' hint masking. It is now masked in every response. App tools still
  return `api_key: null` with `api_key_hint`, and `create_app` still returns
  its new key. `MCP_EXPOSE_API_KEYS=true` exposes both.
- `passcode` (Snowflake) and plural names (`api_keys`, `passwords`,
  `secrets`, `tokens`, `private_keys`) are masked by name.

## 0.4.1 — 2026-09-14

### Security
- Tool results no longer carry secrets beyond app API keys. `get_environment`
  and `call_system_api system/environment` returned the platform
  `license_key`, and service configs returned credentials DreamFactory doesn't
  mask (an MCP service's `oauth_client_secret`, SMTP and AD passwords, cloud
  email keys). Every tool response now replaces properties whose names look
  like secrets (passwords, passphrases, secrets, tokens, private keys,
  license/app/encryption keys, credentials, connection strings, DSNs, and
  `key`) with DreamFactory's protection mask `**********`, at any depth, and
  masks `value` on records with `private: true` (private lookups). Null,
  numbers and booleans pass through. `api_key` keeps its `api_key_hint`
  masking, and `create_app` still returns the new key.
- Credentials stored as name/value entries are masked too. RWS services
  returned `config.headers[].value` (e.g. `Authorization: Basic ...`) and
  `config.parameters[].value` (e.g. `api_key=...`) in the clear, because the
  secret sits next to a `name`. A `value` is now masked when its sibling
  `name` looks like a credential (Authorization, Proxy-Authorization, Cookie,
  Set-Cookie, X-API-Key, or containing auth, token, secret, pass, key,
  session, credential, bearer, or `sig` at a word start). Other headers and
  parameters (Accept, limit, ...) stay readable for debugging, and empty
  values stay empty. Properties named `authorization`, `auth` or `cookie` are
  masked as well.
- Curl options (an RWS service's `config.options`) are masked by option name,
  keyed as `CURLOPT_X`, `X` or the numeric constant: options carrying
  credentials (USERPWD, PROXYUSERPWD, PASSWORD, KEYPASSWD, XOAUTH2_BEARER,
  COOKIE, POSTFIELDS, LOGIN_OPTIONS, ...) and the credential lines of
  HTTPHEADER / PROXYHEADER (`Authorization: **********`). Other options stay
  readable. A password inside any URL is masked in place
  (`http://user:**********@proxy:3128`).
- Write requests drop a property set to exactly `**********` directly on the
  body or directly in `config`, so sending back a config read through this
  server leaves the stored secret unchanged. A mask anywhere deeper, or inside
  a longer string, is refused instead of sent: DreamFactory stores such values
  whole (RWS headers and parameters are deleted and recreated on save,
  `options` is one attribute), so the mask would be saved as the value.

### Added
- `MCP_EXPOSE_SECRETS=true` turns secret masking off.

### Fixed
- `get_service`, `update_service` and `delete_service` accept a service name,
  as their descriptions say. They passed the name straight into
  `system/service/{id}`, which DreamFactory answers with a 404; a name is now
  resolved to its id with a `name='...'` filter first. Values that can't be a
  service name are rejected without a request.

## 0.4.0 — 2026-09-14

Runs as a daemon on the DreamFactory host, not only as a sidecar container.
df-mcp-server's `scripts/start-system-daemon.sh` starts it from
`vendor/dreamfactory/df-system-mcp-server`.

### Added
- `composer.json` (`dreamfactory/df-system-mcp-server`), so composer installs
  the daemon next to df-mcp-server.
- `build/` is committed. `npm start` and `scripts/start-daemon.sh` run
  `node build/index.js` with production dependencies only (no `tsx` at
  runtime). CI fails when `build/` doesn't match `src/`.
- `MCP_SYSTEM_DAEMON_PORT` / `MCP_SYSTEM_DAEMON_HOST`, which take precedence
  over `PORT` / `HOST`.
- `MCP_TRUST_LOOPBACK` (default on): when the daemon listens on loopback, local
  callers may set `X-Mcp-Base-Url` without `MCP_INTERNAL_KEY`, as with
  df-mcp-server's data daemon. `/health` reports `listen` and `loopback_trust`.
- `engines.node` `>=20`.

### Changed
- Defaults suit a daemon next to DreamFactory: listen on `127.0.0.1` (was
  `0.0.0.0`) and call DreamFactory on `http://127.0.0.1/api/v2` (was
  `http://web/api/v2`). The Docker image and `docker-compose.example.yml` still
  set `0.0.0.0` and `http://web/api/v2`, so sidecars behave as before.
- The Docker image runs the committed build with production dependencies
  (was `tsx` plus dev dependencies), and its healthcheck follows `$PORT`.

## 0.3.0 — 2026-09-10

Adds a usage-audit tool and stops sending app API keys to the LLM. Tool count
17 → 18; mirror the new name in the admin UI catalogue (`system-mcp-tools.ts`).

### Security
- App API keys are no longer sent to the LLM. `list_apps`, `get_app` and
  `call_system_api` rewrite every `api_key` property, at any depth (single
  records, `{ resource: [...] }`, related records such as `app_by_role_id`),
  to `api_key: null` plus `api_key_hint: "…" + last 4 characters` (bare `"…"`
  for keys under 16 characters, `null` for no key). Helper: `src/redact.ts`.
- `create_app` still returns the real new key, once; its description now says so.

### Added
- `get_access_audit` (read-only, `src/tools/audit.ts`): wraps
  `GET system/access_usage` (df-system 0.7.0+) with `subject` (`app`|`role`|`user`,
  default `app`), `stale_days` (int ≥ 1, default 90) and `only_flagged`
  (client-side filter to rows where `never_used`, `stale`,
  `disabled_but_attempted` or `role_unreferenced` is true; adds
  `meta.only_flagged` and `meta.unfiltered_count`). Always sends
  `include_never_used=true`. A 404 becomes a "requires a DreamFactory version
  that provides system/access_usage (df-system 0.7.0 or later)" tool error; a
  403 becomes a permission error. The description tells the model to disable
  before deleting, that "never used" only covers the time since
  `meta.tracking_started_at`, and that `last_service`/`last_status` describe
  the last use (401/403 only move `last_denied_at`). It can be hidden with
  `disabled_tools`.
- Proxy-contract cases: `get_access_audit` param passthrough, `only_flagged`,
  argument validation, 404/403 handling, `disabled_tools`.
- `MCP_EXPOSE_API_KEYS=true` env var disables the masking (default: masked).
- `tests/redact.test.ts` (unit) and a proxy-contract case covering masking in
  `list_apps`, `get_app`, `call_system_api` and the unmasked `create_app`.

### Changed
- `get_app` / `list_apps` descriptions no longer advertise the `api_key`
  field ("Crucially, the response includes the api_key field…").
- `TOOL_NAMES` gains `get_access_audit` (between `list_admins` and
  `call_system_api`); smoke test expects 18 tools.
- `SERVER_VERSION` and `package.json` bumped to `0.3.0` (reported by `/health`).

## 0.2.0 — 2026-08-27

Speaks the `df-mcp-server` (PHP) daemon proxy contract so a DreamFactory
`system_mcp` ("System API MCP Server") service can front this daemon with
OAuth 2.1 and the `/api/v2/{service}/rpc` bridge.

### Added
- Routes `POST/GET/DELETE /mcp/:serviceName` (same handlers as `/mcp`; the
  service name is only used in logs) and `GET /ping` (alias of `/health`).
- Envelope unwrap: `POST` bodies of the form
  `{ "_mcpPayload", "_mcpConfig", "_mcpAvailableServices" }` are unwrapped
  before MCP handling; `GET`/`DELETE` read the service config from the
  `X-Mcp-Config` header. Bare JSON-RPC bodies still work (direct mode).
- Per-session context now carries `apiKey` (`X-DreamFactory-API-Key`),
  `baseUrl` (`X-Mcp-Base-Url`, overrides `DREAMFACTORY_URL`) and `traceId`
  (`X-DreamFactory-Trace-Id`); all are forwarded on DreamFactory calls.
- `MCP_INTERNAL_KEY` env: when set, every `/mcp*` request must carry a
  matching `X-Mcp-Internal-Key` or receive `403 {code:-32001}`.
- `disabled_tools` from the service config: listed tools are not registered
  on that session's MCP server (unknown names ignored). `custom_tools` is
  ignored (logged once at debug level).
- Idle-session eviction (`SESSION_TTL_SECONDS`, default 1800).
- `/health` reports `mode: "stateful"` and `active_sessions`.
- `tests/proxy-contract.test.ts` (mock DreamFactory, envelope round-trip,
  header forwarding, 403 gate, `disabled_tools`, `call_system_api` path guard).
  `npm test` now runs every `tests/*.test.ts`.
- Ops: `scripts/start-daemon.sh`, `docker-compose.example.yml`,
  `.github/workflows/ci.yml` (Node 20 + 22).
- `X-Mcp-One-Shot: 1` on `initialize` closes the session after its first
  answered request, so `rpcStateless()`-style callers that never `DELETE`
  do not pin a McpServer for `SESSION_TTL_SECONDS`.
- `MCP_ALLOWED_BASE_URLS` env (extra origins untrusted callers may use in
  `X-Mcp-Base-Url`).
- `tests/path-guard.test.ts`, `tests/trust.test.ts` (unit), plus proxy-contract
  cases for dot-segment bypasses, 404 on unknown session, base-URL hijack and
  one-shot teardown; smoke case for direct-mode base-URL trust.

### Security
- `call_system_api` path guard now validates the resolved URL
  (`src/path-guard.ts`): `system/../db/_table/x`, `/system/%2e%2e/...`,
  backslashes, absolute URLs and embedded `?`/`#` are rejected. Previously a
  dot-segment path passed the `startsWith('system/')` check and WHATWG URL
  normalisation in `fetch` sent it to the data plane.
- `X-Mcp-Base-Url` is trusted only from internal-key-verified callers or
  allowlisted origins, and is bound at `initialize` only (never rebound on a
  later request carrying the same `Mcp-Session-Id`).
- Internal-key comparison uses `crypto.timingSafeEqual`.

### Fixed
- Unknown / evicted `Mcp-Session-Id` now returns
  `404 {code:-32001, message:"Session not found"}` on POST/GET/DELETE (per the
  Streamable HTTP spec and the SDK transport) instead of a misleading 400, so
  SDK clients re-initialize instead of retrying a dead id.

### Changed
- `@modelcontextprotocol/sdk` pinned to `~1.18.2`: 1.23+ (zod v3/v4 compat
  types) makes `tsc` blow past 1.4 GB heap with TS2589 on every
  `server.tool()` call; 1.18.x type-checks in ~150 MB. Bump deliberately.
- `ToolTextResponse` gained index signatures so it satisfies the SDK's
  `CallToolResult` type (previously a latent `tsc` error).
- `registerTools(server, { disabled })` and per-family `registerXxxTools`
  accept the option; tools are declared through `defineTool()`.
- `SERVER_VERSION` bumped to `0.2.0`.

## 0.1.0 — 2026-06-09

Initial import: 17 System API tools (services, service types/environment,
roles, apps/API keys, admins, `call_system_api` escape hatch) over MCP
Streamable HTTP on `POST/GET/DELETE /mcp`, authenticated by
`X-DreamFactory-Session-Token` / `Authorization: Bearer`. Docker image
(node:20-alpine, tsx runtime) and smoke test.
