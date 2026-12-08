import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import { API_KEY_PREFIX } from "../../api-key";
import {
  CLI_BINARY,
  CLI_COMMANDS,
  CLI_CONFIG_FILE,
  CLI_EXIT_CODE,
  CLI_EXIT_CODES,
  CLI_GLOBAL_FLAGS,
  CLI_GROUPS,
  CLI_INSTALL,
  CLI_JSON_ERROR_FIELDS,
  CLI_NODE_VERSION,
  CLI_PACKAGE,
  CLI_SETTINGS,
  CLI_SHARED_FLAGS,
  type CliArgSpec,
  type CliCommandSpec,
  type CliFlagSpec,
  type CliGroupSpec,
  cliCommandSynopsis,
  cliExitCodeHttp,
  cliSynopsis,
  cliTakesFlag,
} from "../../cliSpec";
import { c, code, type DocBlock, type DocPage, list, p, section, table } from "../model";

const groups: ReadonlyArray<CliGroupSpec> = Rec.values(CLI_GROUPS);
const rootCommands: ReadonlyArray<CliCommandSpec> = Rec.values(CLI_COMMANDS);

const flagLabel = (flag: CliFlagSpec) =>
  c(flag.value === "" ? `--${flag.name}` : `--${flag.name} ${flag.value}`);
const argLabel = (arg: CliArgSpec) => c(arg.required ? `<${arg.name}>` : `[<${arg.name}>]`);
const commandLabel = (group: CliGroupSpec, command: CliCommandSpec) =>
  c(`${CLI_BINARY} ${group.name} ${command.name}`);

/** Every command, with its group, for the cross-cutting tables. */
const allCommands = Arr.flatMap(groups, (group) =>
  Arr.map(Rec.values(group.commands), (command) => ({ group, command })),
);
const commandsTaking = (flag: CliFlagSpec) =>
  Arr.filter(allCommands, ({ command }) => cliTakesFlag(command, flag.name));
const commandList = (flag: CliFlagSpec) =>
  Arr.join(
    Arr.map(commandsTaking(flag), ({ group, command }) => commandLabel(group, command)),
    ", ",
  );

/** One row per distinct argument or flag in a group, listing the commands that take it. */
const optionRows = (group: CliGroupSpec) => {
  const entries = Arr.flatMap(Rec.values(group.commands), (command) => [
    ...Arr.map(Rec.values(command.args), (arg) => ({
      label: argLabel(arg),
      description: arg.description,
      command: command.name,
    })),
    ...Arr.map(Rec.values(command.flags), (flag) => ({
      label: flagLabel(flag),
      description: flag.description,
      command: command.name,
    })),
  ]);
  const keyOf = (entry: (typeof entries)[number]) => `${entry.label} ${entry.description}`;
  const keys = Arr.dedupe(Arr.map(entries, keyOf));
  return Arr.map(keys, (key) => {
    const matching = Arr.filter(entries, (entry) => keyOf(entry) === key);
    const first = Option.getOrThrow(Arr.head(matching));
    return [
      first.label,
      Arr.join(
        Arr.map(matching, (entry) => entry.command),
        ", ",
      ),
      first.description,
    ];
  });
};

const groupSection = (group: CliGroupSpec) => {
  const commands = Rec.values(group.commands);
  const options = optionRows(group);
  const blocks: ReadonlyArray<DocBlock> = [
    p(group.description),
    code(
      "text",
      Arr.join(
        Arr.map(commands, (command) => cliSynopsis(group, command)),
        "\n",
      ),
    ),
    table(
      ["Command", "Does"],
      Arr.map(commands, (command) => [commandLabel(group, command), command.description]),
    ),
  ];
  return section(
    `${CLI_BINARY} ${group.name}`,
    options.length === 0 ? blocks : [...blocks, table(["Option", "Used by", "Meaning"], options)],
  );
};

/** `login` and `logout`, which sit directly under the binary. */
const signInSection = section("Sign in and out", [
  code("text", Arr.join(Arr.map(rootCommands, cliCommandSynopsis), "\n")),
  table(
    ["Command", "Does"],
    Arr.map(rootCommands, (command) => [c(`${CLI_BINARY} ${command.name}`), command.description]),
  ),
  table(
    ["Option", "Meaning"],
    Arr.flatMap(rootCommands, (command) =>
      Arr.map(Rec.values(command.flags), (flag) => [flagLabel(flag), flag.description]),
    ),
  ),
]);

const mode = Str.padStart(4, "0")(CLI_CONFIG_FILE.mode.toString(8));
const configFile = `${CLI_CONFIG_FILE.directory}/${CLI_CONFIG_FILE.file}`;
const { input, ifMatch, idempotencyKey } = CLI_SHARED_FLAGS;

export const cliDoc: DocPage = {
  id: "cli",
  path: "/docs/cli",
  mirror: "/docs/cli.md",
  navTitle: "CLI",
  title: "Kvitbit CLI",
  description:
    "Install the kvitbit command from npm or Homebrew and manage contacts, documents, and expenses from the terminal, with JSON output and structured exit codes.",
  blocks: [
    p(
      `The ${c(CLI_BINARY)} command calls the [Kvitbit REST API](/docs/api) with a workspace API key. Use it in shell scripts, CI jobs, or for quick work in a terminal. It lists and creates contacts, documents, and expenses, issues invoices, and looks up Czech companies in ARES. Like the rest of Kvitbit, it is free.`,
    ),
    section("Install", [
      p(
        `Install the ${c(CLI_PACKAGE)} package from npm, or use Homebrew. It needs Node.js ${CLI_NODE_VERSION} or later.`,
      ),
      code("sh", Arr.join([CLI_INSTALL.npm, CLI_INSTALL.homebrew], "\n")),
      p(`To run it once without installing, use ${c(CLI_INSTALL.npx)}.`),
    ]),
    section("Authentication and configuration", [
      p(
        `The CLI authenticates with an API key of the form ${c(`${API_KEY_PREFIX}<key id>_<secret>`)}, which belongs to one workspace. Run ${c(`${CLI_BINARY} login`)} to get one: the CLI prints a one-time secret URL, and opens it in your browser on an interactive terminal. Pick a workspace and scopes in Kvitbit and approve, and the CLI stores the issued key and the workspace UUID. Use ${c("--no-browser")} over SSH or on a headless host. The [authentication guide](/docs/auth#api-keys) covers API keys and scopes.`,
      ),
      code(
        "sh",
        Arr.join(
          [
            `${CLI_BINARY} login`,
            "# or non-interactive (detects the workspace):",
            `printf '%s' "$KVITBIT_API_KEY" | ${CLI_BINARY} login --api-key-stdin`,
            `${CLI_BINARY} config show`,
          ],
          "\n",
        ),
      ),
      p(
        `For CI and scripts, pipe an existing key to ${c("login --api-key-stdin")}, which looks up its workspace, or set the environment variables below. ${c("login")} and ${c("config set")} store the key in the system keyring (macOS Keychain, Linux Secret Service, or Windows Credential Manager) and other settings in ${c(`~/.config/${configFile}`)}, or ${c(`$XDG_CONFIG_HOME/${configFile}`)} when ${c("XDG_CONFIG_HOME")} is set. When no keyring is available, or the saved key cannot be read back, the key goes to that file instead; set ${c("KVITBIT_NO_KEYRING=1")} to skip the keyring. The file has mode ${c(mode)}, so only your user can read it. To keep a key out of your shell history, pipe it in with ${c("--api-key-stdin")} instead of ${c("--api-key")}.`,
      ),
      p(
        `${c("config show")} prints each setting with where it came from, and the key as ${c(`${API_KEY_PREFIX}****`)} plus its last four characters. ${c("logout")} removes the keyring entry, the key and the workspace UUID but keeps a custom base URL; ${c("config clear")} removes the keyring entry and the whole file. Neither revokes the key: do that in Workspace Settings → API keys.`,
      ),
      section("Settings", [
        p(
          "Each setting is read from, in order, its flag, its environment variable, the config file (for the API key, the keyring entry it names), then the default. The keyring is read only when no flag or environment variable gives the key.",
        ),
        table(
          ["Setting", "Flag", "Environment variable", "Default"],
          Arr.map(CLI_SETTINGS, (setting) => [
            setting.description,
            flagLabel(setting.flag),
            c(setting.env),
            Option.match(setting.fallback, { onNone: () => "None", onSome: c }),
          ]),
        ),
        p(
          `Change the base URL for a self-hosted server or a local sandbox. Every request carries the API key, so the base URL must use ${c("https://")}. Plain ${c("http://")} works only for this machine, such as ${c("http://localhost:8080")} for the [local sandbox](/developers#local-sandbox).`,
        ),
      ]),
      section("Global flags", [
        p("Every command accepts these flags. They apply to that one run."),
        table(
          ["Flag", "Meaning"],
          Arr.map(Rec.values(CLI_GLOBAL_FLAGS), (flag) => [flagLabel(flag), flag.description]),
        ),
      ]),
    ]),
    section("Commands", [
      p(
        `Commands that read or change records work in the workspace the API key belongs to. Run any command with ${c("--help")} for its flags. List commands take ${c("--limit")} and ${c("--cursor")}, and print the cursor of the next page when there is one.`,
      ),
      signInSection,
      ...Arr.map(groups, groupSection),
    ]),
    section("Writes", [
      section("Request bodies", [
        p(
          `${flagLabel(input)} takes the request body in the API's JSON format, inline or as ${c("@path/to/file.json")}. The CLI checks it against the API schema before sending anything, and rejects fields the API does not know. Contact field flags such as ${c("--name")} or ${c("--city")} override the same fields from ${c("--input")}.`,
        ),
        p(
          `${c("documents issue <id>")} issues a draft and assigns its document number; ${c('--input {"send": {...}}')} emails it as well. Without an id, ${c("--input")} takes a new document, the same JSON as ${c("documents create")}, and issues it in one step. Pass ${c('{"input": <document>, "send": {...}}')} to email it as well.`,
        ),
      ]),
      section("Revisions", [
        p(
          `Updates, deletes, and issuing a draft need ${flagLabel(ifMatch)} with the record's current ${c("revision")}, which the matching ${c("get")} command prints. If someone changed the record since you read it, the write fails with exit code ${c(String(CLI_EXIT_CODE.notFound))}, the message gives the new revision when the server reports it, and nothing is overwritten. These commands take it: ${commandList(ifMatch)}.`,
        ),
      ]),
      section("Retries", [
        p(
          `A create or issue that ends with exit code ${c(String(CLI_EXIT_CODE.unavailable))} may still have reached the server, and running it again can create a second record. These commands take ${flagLabel(idempotencyKey)}: ${commandList(idempotencyKey)}.`,
        ),
        p(
          "Pass a value you choose (8 to 128 letters, digits, `-` or `_`; a UUID works) and repeat the same command with the same key within 24 hours. The server answers the retry with the first result instead of creating again. The same key with a different body fails with a conflict.",
        ),
      ]),
    ]),
    section("Scripting and exit codes", [
      p(
        `Text output is for reading and may change. Scripts should pass ${c("--json")}: stdout then carries the response in the API's JSON format, and a failure prints one JSON object on stderr.`,
      ),
      code(
        "json",
        '{"error":{"code":"NotFound","message":"Contact 0192f0c4-... not found","status":404}}',
      ),
      table(
        ["Field", "Meaning"],
        Arr.map(CLI_JSON_ERROR_FIELDS, (field) => [c(field.name), field.description]),
      ),
      p("The exit code tells a script what failed:"),
      table(
        ["Code", "Meaning", "HTTP status"],
        Arr.map(CLI_EXIT_CODES, (row) => [c(String(row.code)), row.meaning, cliExitCodeHttp(row)]),
      ),
    ]),
    section("Examples", [
      code(
        "sh",
        Arr.join(
          [
            `${CLI_BINARY} registry lookup 27074358`,
            `${CLI_BINARY} contacts from-ico 27074358 --kind customer`,
            `${CLI_BINARY} contacts list --search acme --json`,
            `${CLI_BINARY} documents create --input @invoice.json --idempotency-key invoice-2026-0042 --json`,
            `${CLI_BINARY} documents get <draft-id> --json | jq .revision`,
            `${CLI_BINARY} documents issue <draft-id> --if-match <revision> --json`,
            `${CLI_BINARY} expenses list --incomplete --limit 20`,
          ],
          "\n",
        ),
      ),
    ]),
    section("Resources", [
      list([
        "[REST API guide](/docs/api): requests, paging, errors, and rate limits.",
        "[Authentication](/docs/auth): API keys and scopes.",
        "[Interactive API reference](/api/v1/docs) and the [OpenAPI document](/api/v1/openapi.json).",
      ]),
    ]),
  ],
};
