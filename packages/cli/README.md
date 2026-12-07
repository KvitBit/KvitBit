# @kvitbit/cli

`kvitbit` calls the Kvitbit REST API from a terminal or a script. It lists and creates contacts, documents and expenses, issues invoices, and looks up Czech companies in ARES.

It needs Node.js 22.14 or later.

## Install

```sh
npm install -g @kvitbit/cli
# or
brew install KvitBit/tap/kvitbit
```

## Sign in

Create an API key in Kvitbit under Workspace Settings, API keys. A key belongs to one workspace, so store that workspace's id with it:

```sh
kvitbit config set --api-key kvb_... --workspace 0192f0c4-...
kvitbit config show
```

`config set` writes `${XDG_CONFIG_HOME:-~/.config}/kvitbit/config.json` with mode 0600. To keep the key out of your shell history, pipe it in with `--api-key-stdin` instead of `--api-key`. `config show` prints the key as `kvb_****` plus its last four characters. `config clear` deletes the file.

Each setting is read from, in order, a flag, an environment variable, the config file, then the default.

| Flag | Environment variable | Default |
|---|---|---|
| `--api-key` | `KVITBIT_API_KEY` | none |
| `--workspace` | `KVITBIT_WORKSPACE_ID` | none |
| `--base-url` | `KVITBIT_BASE_URL` | `https://kvitbit.com` |

Use `--base-url http://localhost:8080` against a local Docker sandbox. Every request carries the API key, so any other base URL must use https.

## Commands

```text
kvitbit config set|show|clear
kvitbit workspaces get [<id>]
kvitbit registry lookup <ico>
kvitbit contacts list [--search <text>] [--kind customer|supplier]
kvitbit contacts get <id>
kvitbit contacts create [--name ...] [--ico ...] [--input <json|@file>] [--idempotency-key <key>]
kvitbit contacts from-ico <ico> [--kind customer|supplier]
kvitbit contacts update <id> --if-match <revision> [field flags] [--input <json|@file>]
kvitbit contacts archive <id>
kvitbit documents list [--kind ...] [--status ...] [--from YYYY-MM-DD] [--to YYYY-MM-DD]
kvitbit documents get <id>
kvitbit documents create --input <json|@file> [--idempotency-key <key>]
kvitbit documents issue <draft id> --if-match <revision> [--input <json|@file>] [--idempotency-key <key>]
kvitbit documents issue --input <json|@file> [--idempotency-key <key>]
kvitbit expenses list [--incomplete]
kvitbit expenses get <id>
kvitbit expenses create --input <json|@file> [--idempotency-key <key>]
kvitbit expenses update <id> --if-match <revision> --input <json|@file>
kvitbit expenses delete <id> --if-match <revision>
```

Run any command with `--help` for its flags. List commands take `--limit` and `--cursor`, and print the cursor of the next page when there is one.

`--input` takes the request body in the API's JSON format, inline or as `@path/to/file.json`. The CLI checks it against the API schema before sending anything, and rejects fields the API does not know. Contact field flags such as `--name` or `--city` override the same fields from `--input`.

Updates, deletes and issuing a draft need `--if-match` with the record's current `revision`, which `get` prints. If someone changed the record since you read it, the write fails with exit code 4 and the new revision, and nothing is overwritten.

`documents issue <id>` issues a draft. Without an id, `--input` takes a new document, the same JSON as `documents create`, and issues it in one step. Pass `{"input": <document>, "send": {...}}` to email it as well.

```sh
kvitbit contacts from-ico 27074358
kvitbit documents create --input @invoice.json --json      # prints the draft with its id and revision
kvitbit documents issue 0192f0c4-... --if-match 1 --json
```

### Retrying

A create or issue that ends with exit code 5 may still have reached the server. Retrying it without a key can create a second record. Pass `--idempotency-key` with a value you choose (8 to 128 letters, digits, `-` or `_`, a UUID works) and repeat the same command with the same key within 24 hours. The server answers the retry with the first result instead of creating again. The same key with a different body fails with a conflict.

## Output and exit codes

Text output is for reading and may change. Scripts should pass `--json`. With `--json`, stdout carries the response in the API's JSON format, and a failure prints `{"error":{"code":"...","message":"...","status":404}}` on stderr.

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | Unexpected error, such as a response the CLI does not understand |
| 2 | Bad usage, invalid input, or a missing API key or workspace |
| 3 | Authentication or permission failure (HTTP 401, 403) |
| 4 | Not found or conflict (HTTP 404, 409, 412, 428) |
| 5 | Rate limited, server error, or network failure (HTTP 429, 5xx) |

## Development

```sh
bun run --filter @kvitbit/cli build   # writes dist/cli.mjs
bun test packages/cli
node packages/cli/dist/cli.mjs --help
```

The build bundles the private `@kvitbit/api-contract` and `@kvitbit/domain` packages into `dist/cli.mjs`, so the published package has no runtime dependencies. Pushing a `cli-v<version>` tag publishes it to npm and updates the Homebrew formula (`.github/workflows/cli-release.yml`).
