/**
 * The live `effect/cli` tree, read through the help each command prints, must equal the shared
 * spec that `/docs/cli` and the README render. Exit codes are checked against real runs.
 */
import { describe, expect, test } from "bun:test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  Api,
  CLI_BINARY,
  CLI_COMMANDS,
  CLI_DESCRIPTION,
  CLI_EXIT_CODE,
  CLI_EXIT_CODES,
  CLI_GLOBAL_FLAGS,
  CLI_GROUPS,
  CLI_JSON_ERROR_FIELDS,
  type CliArgSpec,
  type CliCommandSpec,
  type CliFlagSpec,
  type CliGroupSpec,
} from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as CliOutput from "effect/cli/CliOutput";
import * as Command from "effect/cli/Command";
import type * as HelpDoc from "effect/cli/HelpDoc";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpApi from "effect/http-api/HttpApi";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import type * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { command } from "../src/cli";
import { API_ERROR_STATUS } from "../src/errors";
import { CliHostLive } from "../src/host";
import { KeyringUnavailable } from "../src/keyring";
import { contact } from "./fixtures";
import { authedEnv, runCli } from "./harness";

/** The help document `kvitbit <path> --help` renders. */
const helpDoc = (path: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const shown: Array<HelpDoc.HelpDoc> = [];
    const presenter: CliOutput.Presenter = {
      present: (event) =>
        Effect.sync(() => {
          if (event._tag === "Help") shown.push(event.helpDoc);
        }),
    };
    yield* Command.runWith(command, { version: "0.0.0" })([...path, "--help"]).pipe(
      Effect.provideService(CliOutput.Presenter, presenter),
      Effect.provide([NodeServices.layer, FetchHttpClient.layer, CliHostLive, KeyringUnavailable]),
    );
    return yield* Effect.fromOption(Arr.last(shown));
  });

const flagSignature = (flag: HelpDoc.FlagDoc) => ({
  name: flag.name,
  type: flag.type,
  required: flag.required,
  aliases: flag.aliases,
  description: Option.getOrNull(flag.description),
});
const argSignature = (arg: HelpDoc.ArgDoc) => ({
  name: arg.name,
  required: arg.required,
  variadic: arg.variadic,
  description: Option.getOrNull(arg.description),
});
const subcommandNames = (doc: HelpDoc.HelpDoc) =>
  Arr.flatMap(doc.subcommands ?? [], (group) => Arr.map(group.commands, (sub) => sub.name));

const liveCommand = (path: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const doc = yield* helpDoc(path);
    return {
      name: Option.getOrElse(Arr.last(path), () => CLI_BINARY),
      description: doc.description,
      args: Arr.map(doc.args ?? [], argSignature),
      flags: Arr.map(doc.flags, flagSignature),
      subcommands: subcommandNames(doc),
    };
  });

const groupSpecs: ReadonlyArray<CliGroupSpec> = Rec.values(CLI_GROUPS);
const commandSpecs: ReadonlyArray<CliCommandSpec> = Rec.values(CLI_COMMANDS);
const groupNames = Arr.map(groupSpecs, (group) => group.name);

const liveTree = Effect.gen(function* () {
  const root = yield* liveCommand([]);
  const topLevel = yield* Effect.forEach(
    Arr.filter(root.subcommands, (name) => !Arr.contains(groupNames, name)),
    (name) => liveCommand([name]),
    { concurrency: 1 },
  );
  const groups = yield* Effect.forEach(
    Arr.filter(root.subcommands, (name) => Arr.contains(groupNames, name)),
    (group) =>
      Effect.gen(function* () {
        const node = yield* liveCommand([group]);
        const commands = yield* Effect.forEach(
          node.subcommands,
          (name) => liveCommand([group, name]),
          { concurrency: 1 },
        );
        return { ...node, commands };
      }),
    { concurrency: 1 },
  );
  return { ...root, commands: topLevel, groups };
});

/** `effect/cli` appends a choice flag's values to its description. */
const choicesNote = (flag: CliFlagSpec) =>
  flag.type === "choice" ? ` (choices: ${Arr.join(Str.split(flag.value, "|"), ", ")})` : "";

const specFlag = (flag: CliFlagSpec) => ({
  name: flag.name,
  type: flag.type,
  required: flag.required,
  aliases: [],
  description: `${flag.description}${choicesNote(flag)}`,
});
const specArg = (arg: CliArgSpec) => ({
  name: arg.name,
  required: arg.required,
  variadic: false,
  description: arg.description,
});

const specCommand = (spec: CliCommandSpec) => ({
  name: spec.name,
  description: spec.description,
  args: Arr.map(Rec.values(spec.args), specArg),
  flags: Arr.map(Rec.values(spec.flags), specFlag),
  subcommands: [],
});

const specTree = {
  name: CLI_BINARY,
  description: CLI_DESCRIPTION,
  args: [],
  flags: Arr.map(Rec.values(CLI_GLOBAL_FLAGS), specFlag),
  subcommands: [...Arr.map(commandSpecs, (spec) => spec.name), ...groupNames],
  commands: Arr.map(commandSpecs, specCommand),
  groups: Arr.map(groupSpecs, (group) => {
    const commands = Rec.values(group.commands);
    return {
      name: group.name,
      description: group.description,
      args: [],
      flags: [],
      subcommands: Arr.map(commands, (spec) => spec.name),
      commands: Arr.map(commands, specCommand),
    };
  }),
};

describe("command tree parity", () => {
  test("every group, command, argument and flag matches CLI_COMMANDS, CLI_GROUPS and CLI_GLOBAL_FLAGS", async () => {
    expect(await Effect.runPromise(liveTree)).toEqual(specTree);
  });
});

/** The exit code the spec table gives an HTTP status, read straight from its rows. */
const specExit = (status: number) => {
  const statusClass = status >= 500 ? "5xx" : "4xx";
  const listed = Arr.findFirst(CLI_EXIT_CODES, (row) => Arr.contains(row.statuses, status));
  const byClass = Arr.findFirst(CLI_EXIT_CODES, (row) =>
    Option.contains(row.statusClass, statusClass),
  );
  return listed.pipe(
    Option.orElse(() => byClass),
    Option.map((row) => row.code),
  );
};

/** A declared error's tag: tagged errors carry it as their schema identifier. */
const IDENTIFIER = "identifier";
const tagOf = (schema: Schema.Top): Option.Option<string> => {
  const identifier = schema.ast.annotations?.[IDENTIFIER];
  return Predicate.isString(identifier) ? Option.some(identifier) : Option.none();
};

/** Every error tag the REST API declares, with the statuses it is declared at. */
const declaredErrorStatuses = () => {
  const declared = new Map<string, Set<number>>();
  HttpApi.reflect(Api, {
    onGroup: () => undefined,
    onEndpoint: ({ errors }) => {
      for (const [status, schemas] of errors) {
        for (const tag of Arr.getSomes(Arr.map(schemas, tagOf))) {
          declared.set(tag, (declared.get(tag) ?? new Set()).add(status));
        }
      }
    },
  });
  return new Map(Arr.map([...declared], ([tag, statuses]) => [tag, [...statuses]] as const));
};

const listedStatuses = Arr.flatMap(CLI_EXIT_CODES, (row) => row.statuses);
const probedStatuses = Arr.dedupe([...listedStatuses, 400, 413, 418, 422, 500, 502, 503, 599]);

describe("exit code parity", () => {
  test("the table has one row per code", () => {
    expect(Arr.map(CLI_EXIT_CODES, (row) => row.code)).toEqual(Rec.values(CLI_EXIT_CODE));
  });

  test.each(probedStatuses)("HTTP %d exits with the code the table gives it", async (status) => {
    const outcome = await runCli(["contacts", "get", contact.id, "--json"], {
      env: authedEnv,
      replies: [{ status, body: { _tag: "Probe", message: "probe" } }],
    });
    expect(Option.some(outcome.code)).toEqual(specExit(status));
  });

  test("a response the CLI cannot read exits with the internal code", async () => {
    const outcome = await runCli(["contacts", "get", contact.id, "--json"], {
      env: authedEnv,
      replies: [{ status: 200, body: { unexpected: true } }],
    });
    expect(outcome.code).toBe(CLI_EXIT_CODE.internal);
  });

  test("a success exits with the ok code", async () => {
    const outcome = await runCli(["contacts", "get", contact.id, "--json"], {
      env: authedEnv,
      replies: [{ status: 200, body: contact }],
    });
    expect(outcome.code).toBe(CLI_EXIT_CODE.ok);
  });

  test("each API error tag the CLI maps has a status the API declares for it", () => {
    const declared = declaredErrorStatuses();
    expect(declared.size).toBeGreaterThan(0);
    for (const [tag, statuses] of declared) {
      expect([tag, statuses]).toEqual([tag, expect.arrayContaining([API_ERROR_STATUS[tag]])]);
    }
  });

  test("a usage error exits with the usage code", async () => {
    const outcome = await runCli(["contacts", "nope", "--json"], { env: authedEnv });
    expect(outcome.code).toBe(CLI_EXIT_CODE.usage);
  });

  test("a --json failure prints exactly the CLI_JSON_ERROR_FIELDS on stderr", async () => {
    const outcome = await runCli(["contacts", "get", contact.id, "--json"], {
      env: authedEnv,
      replies: [{ status: 404, body: { _tag: "NotFound", entity: "Contact", id: contact.id } }],
    });
    const error = { code: "NotFound", message: `Contact ${contact.id} not found`, status: 404 };
    expect(Rec.keys(error)).toEqual(Arr.map(CLI_JSON_ERROR_FIELDS, (field) => field.name));
    expect(outcome.errorJson).toEqual({ error });
  });
});
