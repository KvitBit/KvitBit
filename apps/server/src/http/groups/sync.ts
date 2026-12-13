/** `sync` group handlers (http-mcp-contracts 3.5.5): the Workspace change feed. */

import { Api, BrandingView, RequestCaller } from "@kvitbit/api-contract";
import {
  BankAccountView,
  type Forbidden,
  NumberingSeriesView,
  Sync,
  TaxFilingDefaults,
  TaxProfiles,
  TaxProfileView,
  Templates,
  TemplateView,
  type Unavailable,
  Workspaces,
  WorkspaceView,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { encodeJson } from "../../persistence/codec";
import { SyncBroadcaster } from "../../runtime/syncBroadcaster";
import { compact, conditionalGet } from "../conventions";
import { toBrandingView } from "./branding";
import { changeStream, recheckFactory } from "./changeStream";
import { jsonizeTemplate } from "./records/json";

const denied = { _tag: "Denied" } as const;
const SeriesValues = NumberingSeriesView.pipe(Schema.Array);
const TemplateValues = TemplateView.pipe(Schema.Array);
const BankAccountValues = BankAccountView.pipe(Schema.Array);

const tagOf = <S extends Schema.Top>(schema: S, value: Schema.Schema.Type<S>) =>
  Schema.encodeUnknownEffect(Schema.toCodecJson(schema))(value).pipe(
    Effect.map(encodeJson),
    Effect.map((serialized) => Bun.CryptoHasher.hash("sha256", serialized, "hex")),
    Effect.orDie,
  );

const lookupResult = <S extends Schema.Top>(
  known: string | undefined,
  schema: S,
  value: Schema.Schema.Type<S>,
) =>
  tagOf(schema, value).pipe(
    Effect.map((tag) =>
      known === tag ? ({ _tag: "Current" } as const) : ({ _tag: "Fresh", tag, value } as const),
    ),
  );

const lookup = <S extends Schema.Top>(
  known: string | undefined,
  schema: S,
  read: Effect.Effect<Schema.Schema.Type<S>, Forbidden | Unavailable>,
) =>
  read.pipe(
    Effect.flatMap((value) => lookupResult(known, schema, value)),
    Effect.catchTag("Forbidden", () => Effect.succeed(denied)),
  );

const bankAccountsOf = (view: WorkspaceView) => {
  const bankAccounts = Option.getOrNull(Record.get(view, "bankAccounts"));
  return Arr.isArray(bankAccounts)
    ? Arr.map(bankAccounts, (account) => BankAccountView.make(account))
    : [];
};

const currentLookups = Effect.fnUntraced(function* (
  caller: Parameters<Workspaces["Service"]["current"]>[0],
  query: {
    readonly workspace?: string | undefined;
    readonly bankAccounts?: string | undefined;
    readonly branding?: string | undefined;
  },
  workspaces: Workspaces["Service"],
) {
  return yield* workspaces.current(caller).pipe(
    Effect.flatMap((view) =>
      Effect.all(
        {
          workspace: lookupResult(query.workspace, WorkspaceView, view),
          bankAccounts: lookupResult(query.bankAccounts, BankAccountValues, bankAccountsOf(view)),
          branding: Effect.flatMap(toBrandingView(view), (value) =>
            lookupResult(query.branding, BrandingView, value),
          ),
        },
        { concurrency: 1 },
      ),
    ),
    Effect.catchTag("Forbidden", () =>
      Effect.succeed({ workspace: denied, bankAccounts: denied, branding: denied }),
    ),
  );
});

const readLookups = Effect.fnUntraced(function* (
  query: {
    readonly workspace?: string | undefined;
    readonly series?: string | undefined;
    readonly bankAccounts?: string | undefined;
    readonly templates?: string | undefined;
    readonly branding?: string | undefined;
    readonly taxDefaults?: string | undefined;
    readonly taxProfile?: string | undefined;
  },
  caller: Parameters<Workspaces["Service"]["current"]>[0],
  workspaces: Workspaces["Service"],
  templates: Templates["Service"],
  taxProfiles: TaxProfiles["Service"],
) {
  const current = yield* currentLookups(caller, query, workspaces);
  const [series, templateValues] = yield* Effect.all(
    [
      lookup(query.series, SeriesValues, workspaces.listSeries(caller)),
      lookup(
        query.templates,
        TemplateValues,
        Effect.map(templates.list(caller), Arr.map(jsonizeTemplate)),
      ),
    ],
    { concurrency: 1 },
  );
  const taxDefaults = yield* lookup(
    query.taxDefaults,
    TaxFilingDefaults,
    taxProfiles.defaults(caller),
  );
  const base = {
    ...current,
    series,
    templates: templateValues,
    taxDefaults,
  };
  if (query.taxProfile === undefined) return base;
  return {
    ...base,
    taxProfile: yield* lookup(query.taxProfile, TaxProfileView, taxProfiles.get(caller)),
  };
});

export const SyncGroupLive = HttpApiBuilder.group(
  Api,
  "sync",
  Effect.fnUntraced(function* (handlers) {
    const sync = yield* Sync;
    const broadcaster = yield* SyncBroadcaster;
    const workspaces = yield* Workspaces;
    const templates = yield* Templates;
    const taxProfiles = yield* TaxProfiles;
    const makeRecheck = yield* recheckFactory;
    return handlers
      .handle("lookups", ({ query }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          readLookups(query, caller, workspaces, templates, taxProfiles),
        ),
      )
      .handle(
        "changes",
        Effect.fnUntraced(function* ({ query }) {
          const caller = yield* RequestCaller;
          const { collection, ...rest } = query;
          // Validates the cursor before any 304.
          const page = yield* sync.changes(caller, compact({ ...rest, collections: collection }));
          yield* conditionalGet(page.tag);
          return page;
        }),
      )
      .handle(
        "subscribeChanges",
        Effect.fnUntraced(function* ({ params, query, request }) {
          const caller = yield* RequestCaller;
          // Register first so a commit between the probe and the first body pull is buffered.
          const subscription = yield* broadcaster.subscribe(params.workspaceId);
          const cursor = query.cursor ?? request.headers["last-event-id"];
          const catchUp = yield* sync.changes(caller, compact({ cursor, limit: 0 })).pipe(
            Effect.map((page) => page.hasMore),
            Effect.catchTag("Invalid", (error) =>
              error.issues[0].code === "page.cursor_mismatch"
                ? Effect.succeed(true)
                : Effect.fail(error),
            ),
          );
          const { check } = yield* makeRecheck(params.workspaceId);
          yield* HttpEffect.appendPreResponseHandler((_request, response) =>
            response.pipe(
              HttpServerResponse.setHeaders({
                "cache-control": "no-cache, no-transform",
                "x-accel-buffering": "no",
              }),
              Effect.succeed,
            ),
          );
          return changeStream({ subscription, catchUp, check });
        }),
      );
  }),
);
