# @kvitbit/cli

<!-- Generated from packages/api-contract/src/docs/pages/cli.ts by `bun run readme:generate`. -->

Install the kvitbit command from npm or Homebrew and manage contacts, documents, and expenses from the terminal, with JSON output and structured exit codes. The guide is also at https://kvitbit.com/docs/cli.

The `kvitbit` command calls the [Kvitbit REST API](https://kvitbit.com/docs/api) with a workspace API key. Use it in shell scripts, CI jobs, or for quick work in a terminal. It lists and creates contacts, documents, and expenses, issues invoices, and looks up Czech companies in ARES. Like the rest of Kvitbit, it is free.

## Install

Install the `@kvitbit/cli` package from npm, or use Homebrew. It needs Node.js 22.14.0 or later.

```sh
npm install -g @kvitbit/cli
brew install kvitbit/tap/kvitbit
```

To run it once without installing, use `npx @kvitbit/cli --help`.

## Authentication and configuration

The CLI authenticates with an API key of the form `kvb_<key id>_<secret>`, which belongs to one workspace. Run `kvitbit login` to get one: the CLI prints a one-time secret URL, and opens it in your browser on an interactive terminal. Pick a workspace and scopes in Kvitbit and approve, and the CLI stores the issued key and the workspace UUID. Use `--no-browser` over SSH or on a headless host. The [authentication guide](https://kvitbit.com/docs/auth#api-keys) covers API keys and scopes.

```sh
kvitbit login
# or non-interactive (detects the workspace):
printf '%s' "$KVITBIT_API_KEY" | kvitbit login --api-key-stdin
kvitbit config show
```

For CI and scripts, pipe an existing key to `login --api-key-stdin`, which looks up its workspace, or set the environment variables below. `login` and `config set` store the key in the system keyring (macOS Keychain, Linux Secret Service, or Windows Credential Manager) and other settings in `~/.config/kvitbit/config.json`, or `$XDG_CONFIG_HOME/kvitbit/config.json` when `XDG_CONFIG_HOME` is set. When no keyring is available, or the saved key cannot be read back, the key goes to that file instead; set `KVITBIT_NO_KEYRING=1` to skip the keyring. The file has mode `0600`, so only your user can read it. To keep a key out of your shell history, pipe it in with `--api-key-stdin` instead of `--api-key`.

`config show` prints each setting with where it came from, and the key as `kvb_****` plus its last four characters. `logout` removes the keyring entry, the key and the workspace UUID but keeps a custom base URL; `config clear` removes the keyring entry and the whole file. Neither revokes the key: do that in Workspace Settings → API keys.

### Settings

Each setting is read from, in order, its flag, its environment variable, the config file (for the API key, the keyring entry it names), then the default. The keyring is read only when no flag or environment variable gives the key.

| Setting | Flag | Environment variable | Default |
| --- | --- | --- | --- |
| API key | `--api-key <key>` | `KVITBIT_API_KEY` | None |
| Workspace UUID | `--workspace <uuid>` | `KVITBIT_WORKSPACE_ID` | None |
| Server origin | `--base-url <url>` | `KVITBIT_BASE_URL` | `https://kvitbit.com` |

Change the base URL for a self-hosted server or a local sandbox. Every request carries the API key, so the base URL must use `https://`. Plain `http://` works only for this machine, such as `http://localhost:8080` for the [local sandbox](https://kvitbit.com/developers#local-sandbox).

### Global flags

Every command accepts these flags. They apply to that one run.

| Flag | Meaning |
| --- | --- |
| `--api-key <key>` | API key (overrides KVITBIT_API_KEY and the config file) |
| `--workspace <uuid>` | Workspace id (overrides KVITBIT_WORKSPACE_ID and the config file) |
| `--base-url <url>` | Kvitbit origin (default https://kvitbit.com) |
| `--json` | Print JSON on stdout, and errors as JSON on stderr |

## Commands

Commands that read or change records work in the workspace the API key belongs to. Run any command with `--help` for its flags. List commands take `--limit` and `--cursor`, and print the cursor of the next page when there is one.

### Sign in and out

```text
kvitbit login [--name <label>] [--no-browser] [--api-key-stdin]
kvitbit logout
```

| Command | Does |
| --- | --- |
| `kvitbit login` | Sign in via a secret browser URL, or non-interactively with --api-key / --api-key-stdin. |
| `kvitbit logout` | Sign out by removing the API key and workspace from the system keyring and config file. |

| Option | Meaning |
| --- | --- |
| `--name <label>` | Device label shown on the approval page (default: hostname) |
| `--no-browser` | Print the secret sign-in URL without opening a browser |
| `--api-key-stdin` | Non-interactive: read an API key from stdin and auto-detect workspace |

### kvitbit config

Manage the stored API key, workspace and base URL.

```text
kvitbit config set [--api-key-stdin]
kvitbit config show
kvitbit config clear
```

| Command | Does |
| --- | --- |
| `kvitbit config set` | Save --api-key (or --api-key-stdin) to the system keyring, and --workspace and --base-url to the config file. |
| `kvitbit config show` | Show the settings in effect and where each comes from. |
| `kvitbit config clear` | Delete stored credentials from the keyring and config file. |

| Option | Used by | Meaning |
| --- | --- | --- |
| `--api-key-stdin` | set | Read the API key from stdin instead of --api-key |

### kvitbit workspaces

Inspect workspaces.

```text
kvitbit workspaces get [<id>]
```

| Command | Does |
| --- | --- |
| `kvitbit workspaces get` | Show a workspace. An API key works only with the workspace it was created in. |

| Option | Used by | Meaning |
| --- | --- | --- |
| `[<id>]` | get | Workspace id (default: the configured workspace) |

### kvitbit registry

Query the company registry (ARES).

```text
kvitbit registry lookup <ico>
```

| Command | Does |
| --- | --- |
| `kvitbit registry lookup` | Look up a Czech company in the ARES registry by IČO. |

| Option | Used by | Meaning |
| --- | --- | --- |
| `<ico>` | lookup | Company IČO (8 digits) |

### kvitbit contacts

Manage contacts (customers and suppliers).

```text
kvitbit contacts list [--search <text>] [--kind customer|supplier] [--cursor <cursor>] [--limit <n>]
kvitbit contacts get <id>
kvitbit contacts create [--name <text>] [--ico <ico>] [--dic <dic>] [--email <email>] [--phone <phone>] [--street <text>] [--city <text>] [--postal-code <code>] [--country <code>] [--kind customer|supplier] [--input <json|@file>] [--idempotency-key <key>]
kvitbit contacts from-ico <ico> [--kind customer|supplier]
kvitbit contacts update <id> --if-match <revision> [--name <text>] [--ico <ico>] [--dic <dic>] [--email <email>] [--phone <phone>] [--street <text>] [--city <text>] [--postal-code <code>] [--country <code>] [--kind customer|supplier] [--input <json|@file>]
kvitbit contacts archive <id>
```

| Command | Does |
| --- | --- |
| `kvitbit contacts list` | List contacts, sorted by name. |
| `kvitbit contacts get` | Show a contact. |
| `kvitbit contacts create` | Create a contact from field flags, --input, or both. |
| `kvitbit contacts from-ico` | Create a contact from the ARES registry, or refresh the one with this IČO. |
| `kvitbit contacts update` | Update a contact. Fields you leave out keep their value. --if-match takes the revision from `contacts get`. |
| `kvitbit contacts archive` | Archive a contact. |

| Option | Used by | Meaning |
| --- | --- | --- |
| `--search <text>` | list | Match name, IČO, DIČ or billing email |
| `--kind customer\|supplier` | list, create, from-ico, update | customer or supplier |
| `--cursor <cursor>` | list | Continue from the cursor printed by the previous page |
| `--limit <n>` | list | Results per page, 1 to 100 |
| `<id>` | get, update, archive | Contact id |
| `--name <text>` | create, update | Name |
| `--ico <ico>` | create, update | IČO (company id) |
| `--dic <dic>` | create, update | DIČ (VAT id) |
| `--email <email>` | create, update | Billing email |
| `--phone <phone>` | create, update | Phone |
| `--street <text>` | create, update | Street and number |
| `--city <text>` | create, update | City |
| `--postal-code <code>` | create, update | Postal code |
| `--country <code>` | create, update | ISO country code, e.g. CZ |
| `--input <json\|@file>` | create, update | Request body as JSON, or @path to read it from a file |
| `--idempotency-key <key>` | create | Retry key (8-128 letters, digits, - or _); a repeat with the same key does not create twice |
| `<ico>` | from-ico | Company IČO |
| `--if-match <revision>` | update | Revision the record must still be at (its `revision` field); the write fails if it changed |

### kvitbit documents

List, create and issue invoices and other documents.

```text
kvitbit documents list [--kind <kind>] [--status <status>] [--contact <id>] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--search <text>] [--cursor <cursor>] [--limit <n>]
kvitbit documents get <id>
kvitbit documents create --input <json|@file> [--idempotency-key <key>]
kvitbit documents issue [<id>] [--input <json|@file>] [--if-match <revision>] [--idempotency-key <key>]
```

| Command | Does |
| --- | --- |
| `kvitbit documents list` | List documents, newest first. |
| `kvitbit documents get` | Show a document with its lines and totals. |
| `kvitbit documents create` | Create a draft document from JSON. |
| `kvitbit documents issue` | Issue a draft by id (with --if-match), or a new document from --input (a document, or {input, send}). |

| Option | Used by | Meaning |
| --- | --- | --- |
| `--kind <kind>` | list | Document kind, e.g. invoice |
| `--status <status>` | list | Status, e.g. draft or issued |
| `--contact <id>` | list | Contact id |
| `--from YYYY-MM-DD` | list | Issued on or after (YYYY-MM-DD) |
| `--to YYYY-MM-DD` | list | Issued on or before (YYYY-MM-DD) |
| `--search <text>` | list | Match number, contact or text |
| `--cursor <cursor>` | list | Continue from the cursor printed by the previous page |
| `--limit <n>` | list | Results per page, 1 to 100 |
| `<id>` | get | Document id |
| `--input <json\|@file>` | create, issue | Request body as JSON, or @path to read it from a file |
| `--idempotency-key <key>` | create, issue | Retry key (8-128 letters, digits, - or _); a repeat with the same key does not create twice |
| `[<id>]` | issue | Draft to issue (omit to issue straight from --input) |
| `--if-match <revision>` | issue | The draft's revision, required with an id (see `documents get`) |

### kvitbit expenses

Record and manage expenses.

```text
kvitbit expenses list [--incomplete] [--cursor <cursor>] [--limit <n>]
kvitbit expenses get <id>
kvitbit expenses create --input <json|@file> [--idempotency-key <key>]
kvitbit expenses update <id> --input <json|@file> --if-match <revision>
kvitbit expenses delete <id> --if-match <revision>
```

| Command | Does |
| --- | --- |
| `kvitbit expenses list` | List expenses. |
| `kvitbit expenses get` | Show an expense. |
| `kvitbit expenses create` | Record an expense from JSON. |
| `kvitbit expenses update` | Change the fields given in --input; others keep their value. |
| `kvitbit expenses delete` | Delete an expense. |

| Option | Used by | Meaning |
| --- | --- | --- |
| `--incomplete` | list | Only expenses still missing details |
| `--cursor <cursor>` | list | Continue from the cursor printed by the previous page |
| `--limit <n>` | list | Results per page, 1 to 100 |
| `<id>` | get, update, delete | Expense id |
| `--input <json\|@file>` | create, update | Request body as JSON, or @path to read it from a file |
| `--idempotency-key <key>` | create | Retry key (8-128 letters, digits, - or _); a repeat with the same key does not create twice |
| `--if-match <revision>` | update, delete | Revision the record must still be at (its `revision` field); the write fails if it changed |

### kvitbit webhooks

Manage workspace webhooks, signing secret rotation and deliveries.

```text
kvitbit webhooks list
kvitbit webhooks create [--name <text>] [--url <https-url>] [--topics <topic,...>] [--input <json|@file>]
kvitbit webhooks update <id> [--name <text>] [--url <https-url>] [--topics <topic,...>] [--enabled true|false] [--input <json|@file>]
kvitbit webhooks delete <id>
kvitbit webhooks test <id>
kvitbit webhooks rotate-secret <id> [--grace-seconds <seconds>]
kvitbit webhooks expire-previous <id>
kvitbit webhooks deliveries <id> [--cursor <cursor>] [--limit <n>]
kvitbit webhooks redeliver <id> <delivery-id>
```

| Command | Does |
| --- | --- |
| `kvitbit webhooks list` | List workspace webhooks. |
| `kvitbit webhooks create` | Create a workspace webhook. |
| `kvitbit webhooks update` | Update a workspace webhook. |
| `kvitbit webhooks delete` | Delete a workspace webhook. |
| `kvitbit webhooks test` | Send a signed test event to a workspace webhook. |
| `kvitbit webhooks rotate-secret` | Rotate a workspace webhook signing secret with an optional grace window. |
| `kvitbit webhooks expire-previous` | Immediately expire a workspace webhook's previous signing secret. |
| `kvitbit webhooks deliveries` | List workspace webhook deliveries (last 30 days). |
| `kvitbit webhooks redeliver` | Redeliver a recorded workspace webhook delivery. |

| Option | Used by | Meaning |
| --- | --- | --- |
| `--name <text>` | create, update | Webhook name |
| `--url <https-url>` | create, update | HTTPS destination URL |
| `--topics <topic,...>` | create | Comma-separated alert topics to subscribe to |
| `--input <json\|@file>` | create, update | Request body as JSON, or @path to read it from a file |
| `<id>` | update, delete, test, rotate-secret, expire-previous, deliveries, redeliver | Webhook id |
| `--topics <topic,...>` | update | Comma-separated alert topics |
| `--enabled true\|false` | update | Enable or disable deliveries |
| `--grace-seconds <seconds>` | rotate-secret | Grace period in seconds for the previous secret (0 to 604800, default 86400) |
| `--cursor <cursor>` | deliveries | Continue from the cursor printed by the previous page |
| `--limit <n>` | deliveries | Results per page, 1 to 100 |
| `<delivery-id>` | redeliver | Delivery id |

### kvitbit bank-movements

Inspect and reconcile Bank Movements received via Bank Mail Feeds.

```text
kvitbit bank-movements list [--status unmatched|partially_matched|matched|ignored] [--direction in|out] [--bank-account <uuid>] [--search <text>] [--cursor <cursor>] [--limit <n>]
kvitbit bank-movements get <id>
kvitbit bank-movements allocate <id> --input <json|@file> --if-match <revision> [--idempotency-key <key>]
kvitbit bank-movements ignore <id> [--reason <text>] --if-match <revision>
kvitbit bank-movements ignore-remainder <id> [--reason <text>] --if-match <revision>
kvitbit bank-movements reopen <id> --if-match <revision>
```

| Command | Does |
| --- | --- |
| `kvitbit bank-movements list` | List Bank Movements. |
| `kvitbit bank-movements get` | Show a Bank Movement with allocations and candidates. |
| `kvitbit bank-movements allocate` | Allocate a Bank Movement to targets from JSON. |
| `kvitbit bank-movements ignore` | Ignore an unallocated Bank Movement. |
| `kvitbit bank-movements ignore-remainder` | Ignore the remaining unallocated amount of a partially matched movement. |
| `kvitbit bank-movements reopen` | Reopen an ignored or remainder-closed Bank Movement. |

| Option | Used by | Meaning |
| --- | --- | --- |
| `--status unmatched\|partially_matched\|matched\|ignored` | list | Filter by matching status |
| `--direction in\|out` | list | Filter by movement direction |
| `--bank-account <uuid>` | list | Filter by bank account id |
| `--search <text>` | list | Search variable symbol, counterparty, or message |
| `--cursor <cursor>` | list | Continue from the cursor printed by the previous page |
| `--limit <n>` | list | Results per page, 1 to 100 |
| `<id>` | get, allocate, ignore, ignore-remainder, reopen | Bank movement id |
| `--input <json\|@file>` | allocate | Request body as JSON, or @path to read it from a file |
| `--if-match <revision>` | allocate, ignore, ignore-remainder, reopen | Revision the record must still be at (its `revision` field); the write fails if it changed |
| `--idempotency-key <key>` | allocate | Retry key (8-128 letters, digits, - or _); a repeat with the same key does not create twice |
| `--reason <text>` | ignore, ignore-remainder | Optional ignore reason |

## Writes

### Request bodies

`--input <json|@file>` takes the request body in the API's JSON format, inline or as `@path/to/file.json`. The CLI checks it against the API schema before sending anything, and rejects fields the API does not know. Contact field flags such as `--name` or `--city` override the same fields from `--input`.

`documents issue <id>` issues a draft and assigns its document number; `--input {"send": {...}}` emails it as well. Without an id, `--input` takes a new document, the same JSON as `documents create`, and issues it in one step. Pass `{"input": <document>, "send": {...}}` to email it as well.

### Revisions

Updates, deletes, and issuing a draft need `--if-match <revision>` with the record's current `revision`, which the matching `get` command prints. If someone changed the record since you read it, the write fails with exit code `4`, the message gives the new revision when the server reports it, and nothing is overwritten. These commands take it: `kvitbit contacts update`, `kvitbit documents issue`, `kvitbit expenses update`, `kvitbit expenses delete`, `kvitbit bank-movements allocate`, `kvitbit bank-movements ignore`, `kvitbit bank-movements ignore-remainder`, `kvitbit bank-movements reopen`.

### Retries

A create or issue that ends with exit code `5` may still have reached the server, and running it again can create a second record. These commands take `--idempotency-key <key>`: `kvitbit contacts create`, `kvitbit documents create`, `kvitbit documents issue`, `kvitbit expenses create`, `kvitbit bank-movements allocate`.

Pass a value you choose (8 to 128 letters, digits, `-` or `_`; a UUID works) and repeat the same command with the same key within 24 hours. The server answers the retry with the first result instead of creating again. The same key with a different body fails with a conflict.

## Scripting and exit codes

Text output is for reading and may change. Scripts should pass `--json`: stdout then carries the response in the API's JSON format, and a failure prints one JSON object on stderr.

```json
{"error":{"code":"NotFound","message":"Contact 0192f0c4-... not found","status":404}}
```

| Field | Meaning |
| --- | --- |
| `code` | The API error tag, such as `NotFound`, or a CLI code such as `usage` |
| `message` | One line for a person to read |
| `status` | The HTTP status, when the server answered |

The exit code tells a script what failed:

| Code | Meaning | HTTP status |
| --- | --- | --- |
| `0` | Success | 2xx |
| `1` | Unexpected error, such as a response the CLI does not understand | Any other |
| `2` | Bad usage, invalid input, or a missing API key or workspace | Other 4xx, or no request sent |
| `3` | Authentication or permission failure | 401, 403 |
| `4` | Not found, conflict, or a changed revision | 404, 409, 412, 428 |
| `5` | Rate limited, server error, or network failure | 429, 5xx, or no response |

## Examples

```sh
kvitbit registry lookup 27074358
kvitbit contacts from-ico 27074358 --kind customer
kvitbit contacts list --search acme --json
kvitbit documents create --input @invoice.json --idempotency-key invoice-2026-0042 --json
kvitbit documents get <draft-id> --json | jq .revision
kvitbit documents issue <draft-id> --if-match <revision> --json
kvitbit expenses list --incomplete --limit 20
```

## Resources

- [REST API guide](https://kvitbit.com/docs/api): requests, paging, errors, and rate limits.
- [Authentication](https://kvitbit.com/docs/auth): API keys and scopes.
- [Interactive API reference](https://kvitbit.com/api/v1/docs) and the [OpenAPI document](https://kvitbit.com/api/v1/openapi.json).

## Development

```sh
bun run --filter @kvitbit/cli build             # writes dist/cli.mjs
bun test packages/cli
node packages/cli/dist/cli.mjs --help
bun run --filter @kvitbit/cli readme:generate   # rewrites this README
```

Command names, help text, settings and exit codes come from `packages/api-contract/src/cliSpec.ts`, which also renders [the CLI guide](https://kvitbit.com/docs/cli) and this README. Change them there, then run `readme:generate`. `bun run --filter @kvitbit/cli test:docs-parity` fails when the command tree, the exit codes or this README differ from the spec.

The build bundles the private `@kvitbit/api-contract` and `@kvitbit/domain` packages into `dist/cli.mjs`, so the published package has no runtime dependencies. Pushing a `cli-v<version>` tag publishes it to npm and updates the Homebrew formula (`.github/workflows/cli-release.yml`).
