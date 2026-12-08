import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import { API_KEY_PREFIX } from "../../api-key";
import {
  CLI_BINARY,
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
  cliExitCodeHttp,
  cliSynopsis,
  cliTakesFlag,
} from "../../cliSpec";
import { c, code, type DocBlock, type DocPage, list, p, section, table } from "../model";

const groups: ReadonlyArray<CliGroupSpec> = Rec.values(CLI_GROUPS);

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
        `The CLI authenticates with an API key of the form ${c(`${API_KEY_PREFIX}<key id>_<secret>`)}. Create one in Workspace Settings → API keys; the [authentication guide](/docs/auth#api-keys) covers the steps and the scopes. A key belongs to one workspace, so the CLI also needs that workspace's UUID.`,
      ),
      code(
        "sh",
        Arr.join(
          [
            `${CLI_BINARY} config set --api-key ${API_KEY_PREFIX}<key id>_<secret> --workspace <workspace-uuid>`,
            `${CLI_BINARY} config show`,
          ],
          "\n",
        ),
      ),
      p(
        `${c("config set")} writes ${c(`~/.config/${configFile}`)}, or ${c(`$XDG_CONFIG_HOME/${configFile}`)} when ${c("XDG_CONFIG_HOME")} is set. The file has mode ${c(mode)}, so only your user can read it. To keep the key out of your shell history, pipe it in with ${c("--api-key-stdin")} instead of ${c("--api-key")}. ${c("config show")} prints each setting with where it came from, and the key as ${c(`${API_KEY_PREFIX}****`)} plus its last four characters. ${c("config clear")} deletes the file.`,
      ),
      section("Settings", [
        p(
          "Each setting is read from, in order, its flag, its environment variable, the config file, then the default.",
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
