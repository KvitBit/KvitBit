/**
 * The `kvitbit` command line as data: commands, flags, settings and exit codes. `packages/cli`
 * builds its `effect/cli` tree and exit codes from these values, `/docs/cli` and the CLI README
 * render them, and parity tests in `packages/cli/test` compare them with the live command tree.
 */
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import { ContactRole } from "./groups/records";

export const CLI_BINARY = "kvitbit";
export const CLI_PACKAGE = "@kvitbit/cli";
/** Oldest Node.js release the published bundle supports (`engines.node` in its package.json). */
export const CLI_NODE_VERSION = "22.14.0";
export const CLI_DESCRIPTION =
  "Work with Kvitbit invoices, contacts and expenses from the terminal.";

export const CLI_INSTALL = {
  npm: `npm install -g ${CLI_PACKAGE}`,
  homebrew: "brew install kvitbit/tap/kvitbit",
  npx: `npx ${CLI_PACKAGE} --help`,
} as const;

/** How `effect/cli` names a value's type in help output. */
export type CliValueType = "string" | "integer" | "boolean" | "choice";

export interface CliFlagSpec {
  /** Without the leading `--`. */
  readonly name: string;
  readonly type: CliValueType;
  /** Placeholder after the flag in a synopsis, such as `<text>`; empty for a boolean switch. */
  readonly value: string;
  readonly required: boolean;
  readonly description: string;
}

export interface CliArgSpec {
  readonly name: string;
  readonly required: boolean;
  readonly description: string;
}

export interface CliCommandSpec {
  readonly name: string;
  readonly description: string;
  readonly args: Readonly<Record<string, CliArgSpec>>;
  readonly flags: Readonly<Record<string, CliFlagSpec>>;
}

export interface CliGroupSpec {
  readonly name: string;
  readonly description: string;
  readonly commands: Readonly<Record<string, CliCommandSpec>>;
}

const text = (name: string, value: string, description: string): CliFlagSpec => ({
  name,
  type: "string",
  value,
  required: false,
  description,
});
const required = (spec: CliFlagSpec): CliFlagSpec => ({ ...spec, required: true });
const integer = (name: string, value: string, description: string): CliFlagSpec => ({
  ...text(name, value, description),
  type: "integer",
});
const choice = (name: string, choices: ReadonlyArray<string>, description: string) =>
  ({ ...text(name, Arr.join(choices, "|"), description), type: "choice" }) satisfies CliFlagSpec;
const toggle = (name: string, description: string): CliFlagSpec => ({
  ...text(name, "", description),
  type: "boolean",
});
const arg = (name: string, description: string): CliArgSpec => ({
  name,
  required: true,
  description,
});
const optionalArg = (name: string, description: string): CliArgSpec => ({
  ...arg(name, description),
  required: false,
});

const defineCommand = <
  const Args extends Readonly<Record<string, CliArgSpec>>,
  const Flags extends Readonly<Record<string, CliFlagSpec>>,
>(
  name: string,
  description: string,
  parts: { readonly args: Args; readonly flags: Flags },
) => ({ name, description, ...parts });

/** Global flags every command accepts. */
export const CLI_GLOBAL_FLAGS = {
  apiKey: text("api-key", "<key>", "API key (overrides KVITBIT_API_KEY and the config file)"),
  workspace: text(
    "workspace",
    "<uuid>",
    "Workspace id (overrides KVITBIT_WORKSPACE_ID and the config file)",
  ),
  baseUrl: text("base-url", "<url>", "Kvitbit origin (default https://kvitbit.com)"),
  json: toggle("json", "Print JSON on stdout, and errors as JSON on stderr"),
} as const;

/** Flags several commands share with one meaning. */
export const CLI_SHARED_FLAGS = {
  cursor: text("cursor", "<cursor>", "Continue from the cursor printed by the previous page"),
  limit: integer("limit", "<n>", "Results per page, 1 to 100"),
  input: text("input", "<json|@file>", "Request body as JSON, or @path to read it from a file"),
  ifMatch: required(
    text(
      "if-match",
      "<revision>",
      "Revision the record must still be at (its `revision` field); the write fails if it changed",
    ),
  ),
  idempotencyKey: text(
    "idempotency-key",
    "<key>",
    "Retry key (8-128 letters, digits, - or _); a repeat with the same key does not create twice",
  ),
} as const;

const { cursor, limit, input, ifMatch, idempotencyKey } = CLI_SHARED_FLAGS;
const contactKind = choice("kind", ContactRole.literals, "customer or supplier");

/** Contact field flags; each overrides the same field from `--input`. */
const contactFields = {
  name: text("name", "<text>", "Name"),
  ico: text("ico", "<ico>", "IČO (company id)"),
  dic: text("dic", "<dic>", "DIČ (VAT id)"),
  email: text("email", "<email>", "Billing email"),
  phone: text("phone", "<phone>", "Phone"),
  street: text("street", "<text>", "Street and number"),
  city: text("city", "<text>", "City"),
  postalCode: text("postal-code", "<code>", "Postal code"),
  country: text("country", "<code>", "ISO country code, e.g. CZ"),
  kind: contactKind,
  input,
} as const;

/** Commands directly under `kvitbit`, listed by help before the groups. */
export const CLI_COMMANDS = {
  login: defineCommand(
    "login",
    "Sign in via a secret browser URL, or non-interactively with --api-key / --api-key-stdin.",
    {
      args: {},
      flags: {
        name: text(
          "name",
          "<label>",
          "Device label shown on the approval page (default: hostname)",
        ),
        noBrowser: toggle("no-browser", "Print the secret sign-in URL without opening a browser"),
        apiKeyStdin: toggle(
          "api-key-stdin",
          "Non-interactive: read an API key from stdin and auto-detect workspace",
        ),
      },
    },
  ),
  logout: defineCommand(
    "logout",
    "Sign out by removing the API key and workspace from the system keyring and config file.",
    { args: {}, flags: {} },
  ),
} as const satisfies Readonly<Record<string, CliCommandSpec>>;

/** Every command group under `kvitbit`, in the order help lists them. */
export const CLI_GROUPS = {
  config: {
    name: "config",
    description: "Manage the stored API key, workspace and base URL.",
    commands: {
      set: defineCommand(
        "set",
        "Save --api-key (or --api-key-stdin) to the system keyring, and --workspace and --base-url to the config file.",
        {
          args: {},
          flags: {
            apiKeyStdin: toggle(
              "api-key-stdin",
              "Read the API key from stdin instead of --api-key",
            ),
          },
        },
      ),
      show: defineCommand("show", "Show the settings in effect and where each comes from.", {
        args: {},
        flags: {},
      }),
      clear: defineCommand("clear", "Delete stored credentials from the keyring and config file.", {
        args: {},
        flags: {},
      }),
    },
  },
  workspaces: {
    name: "workspaces",
    description: "Inspect workspaces.",
    commands: {
      get: defineCommand(
        "get",
        "Show a workspace. An API key works only with the workspace it was created in.",
        {
          args: { id: optionalArg("id", "Workspace id (default: the configured workspace)") },
          flags: {},
        },
      ),
    },
  },
  registry: {
    name: "registry",
    description: "Query the company registry (ARES).",
    commands: {
      lookup: defineCommand("lookup", "Look up a Czech company in the ARES registry by IČO.", {
        args: { ico: arg("ico", "Company IČO (8 digits)") },
        flags: {},
      }),
    },
  },
  contacts: {
    name: "contacts",
    description: "Manage contacts (customers and suppliers).",
    commands: {
      list: defineCommand("list", "List contacts, sorted by name.", {
        args: {},
        flags: {
          search: text("search", "<text>", "Match name, IČO, DIČ or billing email"),
          kind: contactKind,
          cursor,
          limit,
        },
      }),
      get: defineCommand("get", "Show a contact.", {
        args: { id: arg("id", "Contact id") },
        flags: {},
      }),
      create: defineCommand("create", "Create a contact from field flags, --input, or both.", {
        args: {},
        flags: { ...contactFields, idempotencyKey },
      }),
      fromIco: defineCommand(
        "from-ico",
        "Create a contact from the ARES registry, or refresh the one with this IČO.",
        { args: { ico: arg("ico", "Company IČO") }, flags: { kind: contactKind } },
      ),
      update: defineCommand(
        "update",
        "Update a contact. Fields you leave out keep their value. --if-match takes the revision from `contacts get`.",
        { args: { id: arg("id", "Contact id") }, flags: { ifMatch, ...contactFields } },
      ),
      archive: defineCommand("archive", "Archive a contact.", {
        args: { id: arg("id", "Contact id") },
        flags: {},
      }),
    },
  },
  documents: {
    name: "documents",
    description: "List, create and issue invoices and other documents.",
    commands: {
      list: defineCommand("list", "List documents, newest first.", {
        args: {},
        flags: {
          kind: text("kind", "<kind>", "Document kind, e.g. invoice"),
          status: text("status", "<status>", "Status, e.g. draft or issued"),
          contact: text("contact", "<id>", "Contact id"),
          from: text("from", "YYYY-MM-DD", "Issued on or after (YYYY-MM-DD)"),
          to: text("to", "YYYY-MM-DD", "Issued on or before (YYYY-MM-DD)"),
          search: text("search", "<text>", "Match number, contact or text"),
          cursor,
          limit,
        },
      }),
      get: defineCommand("get", "Show a document with its lines and totals.", {
        args: { id: arg("id", "Document id") },
        flags: {},
      }),
      create: defineCommand("create", "Create a draft document from JSON.", {
        args: {},
        flags: { input: required(input), idempotencyKey },
      }),
      issue: defineCommand(
        "issue",
        "Issue a draft by id (with --if-match), or a new document from --input (a document, or {input, send}).",
        {
          args: { id: optionalArg("id", "Draft to issue (omit to issue straight from --input)") },
          flags: {
            input,
            ifMatch: {
              ...ifMatch,
              required: false,
              description: "The draft's revision, required with an id (see `documents get`)",
            },
            idempotencyKey,
          },
        },
      ),
    },
  },
  expenses: {
    name: "expenses",
    description: "Record and manage expenses.",
    commands: {
      list: defineCommand("list", "List expenses.", {
        args: {},
        flags: {
          incomplete: toggle("incomplete", "Only expenses still missing details"),
          cursor,
          limit,
        },
      }),
      get: defineCommand("get", "Show an expense.", {
        args: { id: arg("id", "Expense id") },
        flags: {},
      }),
      create: defineCommand("create", "Record an expense from JSON.", {
        args: {},
        flags: { input: required(input), idempotencyKey },
      }),
      update: defineCommand(
        "update",
        "Change the fields given in --input; others keep their value.",
        {
          args: { id: arg("id", "Expense id") },
          flags: { input: required(input), ifMatch },
        },
      ),
      delete: defineCommand("delete", "Delete an expense.", {
        args: { id: arg("id", "Expense id") },
        flags: { ifMatch },
      }),
    },
  },
  webhooks: {
    name: "webhooks",
    description: "Manage workspace webhooks, signing secret rotation and deliveries.",
    commands: {
      list: defineCommand("list", "List workspace webhooks.", {
        args: {},
        flags: {},
      }),
      create: defineCommand("create", "Create a workspace webhook.", {
        args: {},
        flags: {
          name: text("name", "<text>", "Webhook name"),
          url: text("url", "<https-url>", "HTTPS destination URL"),
          topics: text("topics", "<topic,...>", "Comma-separated alert topics to subscribe to"),
          input,
        },
      }),
      update: defineCommand("update", "Update a workspace webhook.", {
        args: { id: arg("id", "Webhook id") },
        flags: {
          name: text("name", "<text>", "Webhook name"),
          url: text("url", "<https-url>", "HTTPS destination URL"),
          topics: text("topics", "<topic,...>", "Comma-separated alert topics"),
          enabled: choice("enabled", ["true", "false"], "Enable or disable deliveries"),
          input,
        },
      }),
      delete: defineCommand("delete", "Delete a workspace webhook.", {
        args: { id: arg("id", "Webhook id") },
        flags: {},
      }),
      test: defineCommand("test", "Send a signed test event to a workspace webhook.", {
        args: { id: arg("id", "Webhook id") },
        flags: {},
      }),
      rotateSecret: defineCommand(
        "rotate-secret",
        "Rotate a workspace webhook signing secret with an optional grace window.",
        {
          args: { id: arg("id", "Webhook id") },
          flags: {
            graceSeconds: integer(
              "grace-seconds",
              "<seconds>",
              "Grace period in seconds for the previous secret (0 to 604800, default 86400)",
            ),
          },
        },
      ),
      expirePrevious: defineCommand(
        "expire-previous",
        "Immediately expire a workspace webhook's previous signing secret.",
        {
          args: { id: arg("id", "Webhook id") },
          flags: {},
        },
      ),
      deliveries: defineCommand("deliveries", "List workspace webhook deliveries (last 30 days).", {
        args: { id: arg("id", "Webhook id") },
        flags: { cursor, limit },
      }),
      redeliver: defineCommand("redeliver", "Redeliver a recorded workspace webhook delivery.", {
        args: {
          id: arg("id", "Webhook id"),
          deliveryId: arg("delivery-id", "Delivery id"),
        },
        flags: {},
      }),
    },
  },
  bankMovements: {
    name: "bank-movements",
    description: "Inspect and reconcile Bank Movements received via Bank Mail Feeds.",
    commands: {
      list: defineCommand("list", "List Bank Movements.", {
        args: {},
        flags: {
          status: choice(
            "status",
            ["unmatched", "partially_matched", "matched", "ignored"],
            "Filter by matching status",
          ),
          direction: choice("direction", ["in", "out"], "Filter by movement direction"),
          bankAccount: text("bank-account", "<uuid>", "Filter by bank account id"),
          search: text("search", "<text>", "Search variable symbol, counterparty, or message"),
          cursor,
          limit,
        },
      }),
      get: defineCommand("get", "Show a Bank Movement with allocations and candidates.", {
        args: { id: arg("id", "Bank movement id") },
        flags: {},
      }),
      allocate: defineCommand("allocate", "Allocate a Bank Movement to targets from JSON.", {
        args: { id: arg("id", "Bank movement id") },
        flags: { input: required(input), ifMatch, idempotencyKey },
      }),
      ignore: defineCommand("ignore", "Ignore an unallocated Bank Movement.", {
        args: { id: arg("id", "Bank movement id") },
        flags: { reason: text("reason", "<text>", "Optional ignore reason"), ifMatch },
      }),
      ignoreRemainder: defineCommand(
        "ignore-remainder",
        "Ignore the remaining unallocated amount of a partially matched movement.",
        {
          args: { id: arg("id", "Bank movement id") },
          flags: { reason: text("reason", "<text>", "Optional ignore reason"), ifMatch },
        },
      ),
      reopen: defineCommand("reopen", "Reopen an ignored or remainder-closed Bank Movement.", {
        args: { id: arg("id", "Bank movement id") },
        flags: { ifMatch },
      }),
    },
  },
} as const satisfies Readonly<Record<string, CliGroupSpec>>;

/** Environment variables, each the fallback for a global flag. */
export const CLI_ENV = {
  apiKey: "KVITBIT_API_KEY",
  workspaceId: "KVITBIT_WORKSPACE_ID",
  baseUrl: "KVITBIT_BASE_URL",
} as const;

export const CLI_DEFAULT_BASE_URL = "https://kvitbit.com";

/** The settings each command resolves: flag, then environment, then config file, then default. */
export const CLI_SETTINGS = [
  {
    key: "apiKey",
    flag: CLI_GLOBAL_FLAGS.apiKey,
    env: CLI_ENV.apiKey,
    description: "API key",
    fallback: Option.none<string>(),
  },
  {
    key: "workspaceId",
    flag: CLI_GLOBAL_FLAGS.workspace,
    env: CLI_ENV.workspaceId,
    description: "Workspace UUID",
    fallback: Option.none<string>(),
  },
  {
    key: "baseUrl",
    flag: CLI_GLOBAL_FLAGS.baseUrl,
    env: CLI_ENV.baseUrl,
    description: "Server origin",
    fallback: Option.some(CLI_DEFAULT_BASE_URL),
  },
] as const;

export const CLI_CONFIG_FILE = {
  /** Under `$XDG_CONFIG_HOME`, else `~/.config`. */
  directory: "kvitbit",
  file: "config.json",
  /** The file holds an API key, so only its owner may read it. */
  mode: 0o600,
} as const;

export const CLI_EXIT_CODE = {
  ok: 0,
  internal: 1,
  usage: 2,
  auth: 3,
  notFound: 4,
  unavailable: 5,
} as const;
export type CliExitCode = (typeof CLI_EXIT_CODE)[keyof typeof CLI_EXIT_CODE];

export interface CliExitCodeSpec {
  readonly code: CliExitCode;
  readonly meaning: string;
  /** HTTP statuses that map to this code. */
  readonly statuses: ReadonlyArray<number>;
  /** Unlisted statuses in this class map here too. */
  readonly statusClass: Option.Option<"4xx" | "5xx">;
  /** Rest of the HTTP column after the statuses, such as `no response` or `2xx`. */
  readonly otherwise: Option.Option<string>;
}

export const CLI_EXIT_CODES: ReadonlyArray<CliExitCodeSpec> = [
  {
    code: CLI_EXIT_CODE.ok,
    meaning: "Success",
    statuses: [],
    statusClass: Option.none(),
    otherwise: Option.some("2xx"),
  },
  {
    code: CLI_EXIT_CODE.internal,
    meaning: "Unexpected error, such as a response the CLI does not understand",
    statuses: [],
    statusClass: Option.none(),
    otherwise: Option.some("any other"),
  },
  {
    code: CLI_EXIT_CODE.usage,
    meaning: "Bad usage, invalid input, or a missing API key or workspace",
    statuses: [],
    statusClass: Option.some("4xx"),
    otherwise: Option.some("no request sent"),
  },
  {
    code: CLI_EXIT_CODE.auth,
    meaning: "Authentication or permission failure",
    statuses: [401, 403],
    statusClass: Option.none(),
    otherwise: Option.none(),
  },
  {
    code: CLI_EXIT_CODE.notFound,
    meaning: "Not found, conflict, or a changed revision",
    statuses: [404, 409, 412, 428],
    statusClass: Option.none(),
    otherwise: Option.none(),
  },
  {
    code: CLI_EXIT_CODE.unavailable,
    meaning: "Rate limited, server error, or network failure",
    statuses: [429],
    statusClass: Option.some("5xx"),
    otherwise: Option.some("no response"),
  },
];

const statusClassOf = (status: number) => {
  if (status >= 500) return Option.some("5xx");
  if (status >= 400) return Option.some("4xx");
  return Option.none();
};

/** The exit code for a failed request answered with `status`. */
export const cliExitCodeForStatus = (status: number): CliExitCode => {
  const statusClass = statusClassOf(status);
  const listed = Arr.findFirst(CLI_EXIT_CODES, (entry) => Arr.contains(entry.statuses, status));
  const byClass = Arr.findFirst(
    CLI_EXIT_CODES,
    (entry) => Option.isSome(statusClass) && Option.contains(entry.statusClass, statusClass.value),
  );
  return listed.pipe(
    Option.orElse(() => byClass),
    Option.match({
      onNone: () => CLI_EXIT_CODE.internal,
      onSome: (entry) => entry.code,
    }),
  );
};

const listedClasses = Arr.getSomes(
  Arr.flatMap(CLI_EXIT_CODES, (entry) => Arr.map(entry.statuses, statusClassOf)),
);

/** The HTTP column of the exit code table: listed statuses, the status class, then the rest. */
export const cliExitCodeHttp = (entry: CliExitCodeSpec): string => {
  const classText = Option.map(entry.statusClass, (statusClass) =>
    Arr.contains(listedClasses, statusClass) ? `other ${statusClass}` : statusClass,
  );
  const parts = [...Arr.map(entry.statuses, String), ...Option.toArray(classText)];
  const joined = entry.otherwise.pipe(
    Option.match({
      onNone: () => parts,
      onSome: (rest) => (parts.length === 0 ? [rest] : [...parts, `or ${rest}`]),
    }),
    Arr.join(", "),
  );
  return Str.capitalize(joined);
};

/** With `--json`, a failure prints `{"error": {...}}` with these fields on stderr. */
export const CLI_JSON_ERROR_FIELDS = [
  {
    name: "code",
    description: "The API error tag, such as `NotFound`, or a CLI code such as `usage`",
  },
  { name: "message", description: "One line for a person to read" },
  { name: "status", description: "The HTTP status, when the server answered" },
] as const;

/** Whether `command` takes the flag named `flagName` (without `--`). */
export const cliTakesFlag: {
  (flagName: string): (command: CliCommandSpec) => boolean;
  (command: CliCommandSpec, flagName: string): boolean;
} = Fn.dual(2, (command: CliCommandSpec, flagName: string): boolean =>
  Arr.some(Rec.values(command.flags), (flag) => flag.name === flagName),
);

const flagUsage = (flag: CliFlagSpec) => {
  const usage = flag.value === "" ? `--${flag.name}` : `--${flag.name} ${flag.value}`;
  return flag.required ? usage : `[${usage}]`;
};
const argUsage = (spec: CliArgSpec) => (spec.required ? `<${spec.name}>` : `[<${spec.name}>]`);

const synopsisLine = (path: ReadonlyArray<string>, command: CliCommandSpec): string =>
  Arr.join(
    [
      CLI_BINARY,
      ...path,
      command.name,
      ...Arr.map(Rec.values(command.args), argUsage),
      ...Arr.map(Rec.values(command.flags), flagUsage),
    ],
    " ",
  );

/** One synopsis line, such as `kvitbit contacts get <id>`. */
export const cliSynopsis: {
  (command: CliCommandSpec): (group: CliGroupSpec) => string;
  (group: CliGroupSpec, command: CliCommandSpec): string;
} = Fn.dual(2, (group: CliGroupSpec, command: CliCommandSpec): string =>
  synopsisLine([group.name], command),
);

/** The synopsis of a command in `CLI_COMMANDS`, such as `kvitbit login [--no-browser]`. */
export const cliCommandSynopsis = (command: CliCommandSpec): string => synopsisLine([], command);
