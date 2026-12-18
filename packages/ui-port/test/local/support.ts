/**
 * A scripted server for engine tests: contacts with revisions, a change feed, and switches for
 * offline and one-off replies. Only what the engine tests exercise; not a contract model.
 */

import { Api } from "@kvitbit/api-contract";
import { WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";

import { UiError } from "../../src/api/errors";
import { stringifyJson } from "../../src/json";
import {
  type ChangesReply,
  type Intent,
  LocalClock,
  LocalMemory,
  LocalRemote,
  type LocalRemoteShape,
  type Origin,
  type Reply,
  type SendResult,
} from "../../src/local";
import { LocalEngineTesting } from "../../src/local/engine/layer";
import { clock as makeTestClock, type TestClock } from "../../src/local/memory";

export const WS = WorkspaceId.make("01932f5e-7b6a-7c3d-8e9f-0a1b2c3d4e5f");
export const WS2 = WorkspaceId.make("01932f5e-7b6a-7c3d-8e9f-0a1b2c3d4e60");
export const C1 = "01932f5e-7b6a-7c3d-8e9f-000000000001";
export const C2 = "01932f5e-7b6a-7c3d-8e9f-000000000002";
export const USER = "user-1";

interface Row {
  readonly revision: number;
  readonly body: { readonly [key: string]: Schema.Json };
}

type Change = Extract<ChangesReply, { _tag: "Page" }>["changes"][number];

export interface Server {
  role?: "member" | "accountant";
  readonly contacts: Map<string, Row>;
  readonly feed: Array<Change>;
  readonly sent: Array<Intent>;
  /** Replies the next sends return, before the scripted behaviour. */
  readonly next: Array<Reply>;
  up: boolean;
  /** How long each send takes (Effect time: tests move it with TestClock). */
  sendDelay: Duration.Input | null;
  /** The feed forgot cursors before this seq (compaction): older cursors get 422. */
  forgottenBefore: number;
}

export const makeServer = (): Server => ({
  contacts: new Map(),
  feed: [],
  sent: [],
  next: [],
  up: true,
  sendDelay: null,
  forgottenBefore: 0,
});

const contactBody = (id: string, revision: number, name: string) => ({
  id,
  name,
  roles: ["customer"],
  ico: null,
  dic: null,
  legalForm: null,
  address: { street: null, city: null, postalCode: null, country: "CZ" },
  billingEmails: [],
  phone: null,
  note: null,
  archived: false,
  registryFetchedAt: null,
  revision,
  defaults: {},
});

const record = (server: Server, id: string, op: "upsert" | "delete", revision: number) =>
  server.feed.push({ seq: server.feed.length + 1, collection: "contacts", id, op, revision });

/** A server-side write, as another device would make it. */
const serverPut = (server: Server, id: string, name: string) => {
  const revision = (server.contacts.get(id)?.revision ?? 0) + 1;
  server.contacts.set(id, { revision, body: contactBody(id, revision, name) });
  record(server, id, "upsert", revision);
};

/** A server-side delete: the feed carries a tombstone. */
const serverDelete = (server: Server, id: string) => {
  const revision = (server.contacts.get(id)?.revision ?? 0) + 1;
  server.contacts.delete(id);
  record(server, id, "delete", revision);
};

const http = (status: number, code: string | null = null): Reply => ({
  _tag: "Http",
  status,
  code,
  lostWorkspace: false,
});

const Named = Schema.Struct({ name: Schema.String });

const nameOf = (intent: Intent): string =>
  Option.match(Schema.decodeUnknownOption(Named)(intent.payload), {
    onNone: () => "",
    onSome: (named) => named.name,
  });

const accept = (server: Server, intent: Intent, targetId: string | null): Reply => {
  if (intent.kind === "contacts.create") {
    const id = `01932f5e-7b6a-7c3d-8e9f-${Str.padStart(12, "0")(String(server.contacts.size + 1))}`;
    serverPut(server, id, nameOf(intent));
    const row = server.contacts.get(id);
    return { _tag: "Ok", id, revision: row?.revision ?? 1, body: row?.body ?? {} };
  }
  if (intent.kind === "contacts.update" && targetId !== null) {
    const row = server.contacts.get(targetId);
    if (row === undefined) return http(404, "not_found");
    if (intent.expectedRevision !== row.revision) return http(412, "precondition_failed");
    serverPut(server, targetId, nameOf(intent));
    const next = server.contacts.get(targetId);
    return { _tag: "Ok", id: targetId, revision: next?.revision ?? 0, body: next?.body ?? {} };
  }
  return http(400, "unsupported_in_fake");
};

const send = (server: Server, intent: Intent, targetId: string | null): SendResult => {
  server.sent.push(intent);
  if (!server.up) return { reply: { _tag: "Network" }, error: UiError.offline };
  const scripted = server.next.shift();
  const reply = scripted ?? accept(server, intent, targetId);
  return {
    reply,
    error:
      reply._tag === "Ok" ? null : UiError.unexpected(reply._tag === "Http" ? reply.status : null),
  };
};

const contactsPage = (server: Server) => {
  const items = Arr.map([...server.contacts.values()], (row) => row.body);
  return {
    _tag: "Fresh" as const,
    body: { items, nextCursor: null },
    ids: [...server.contacts.keys()],
    revisions: Arr.map([...server.contacts.values()], (row) => row.revision),
    tag: `t${server.feed.length}`,
  };
};

const changes = (server: Server, cursor: string | null, limit: number): ChangesReply => {
  const from = cursor === null ? server.feed.length : Number(cursor);
  if (cursor !== null && from < server.forgottenBefore) return { _tag: "CursorMismatch" };
  const slice = limit === 0 ? [] : server.feed.slice(from, from + limit);
  const nextCursor = String(from + slice.length);
  return {
    _tag: "Page",
    changes: slice,
    nextCursor,
    hasMore: from + slice.length < server.feed.length,
    tag: `f${server.feed.length}`,
  };
};

const unreachable = <A>(server: Server, answer: () => A) =>
  server.up ? Effect.sync(answer) : Effect.fail(UiError.offline);

const offlineClient = (server: Server) =>
  HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(
          stringifyJson(
            Str.endsWith(request.url, "/workspaces")
              ? [
                  {
                    id: WS,
                    name: "Test",
                    slug: "test",
                    role: server.role ?? "member",
                    memberCount: 1,
                    taxRegime: "non_vat_payer",
                    closed: false,
                  },
                ]
              : {},
          ),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        ),
      ),
    ),
  );

export const remoteOf = (server: Server) =>
  Effect.map(
    HttpApiClient.make(Api, { baseUrl: "http://fake" }).pipe(
      Effect.provideService(HttpClient.HttpClient, offlineClient(server)),
    ),
    (client): LocalRemoteShape => ({
      lookups: () => Effect.fail(UiError.offline),
      preferences: Effect.fail(UiError.offline),
      send: (intent, targetId) =>
        Effect.andThen(
          server.sendDelay === null ? Effect.void : Effect.sleep(server.sendDelay),
          Effect.sync(() => send(server, intent, targetId)),
        ),
      list: (_workspaceId, collection, _query, ifNoneMatch) =>
        unreachable(server, () => {
          const page =
            collection === "documents"
              ? {
                  _tag: "Fresh" as const,
                  body: { items: [], nextCursor: null },
                  ids: [],
                  revisions: [],
                  tag: "empty",
                }
              : contactsPage(server);
          return ifNoneMatch === page.tag ? { _tag: "NotModified" as const } : page;
        }),
      get: (_workspaceId, _collection, id) =>
        unreachable(server, () => {
          const row = server.contacts.get(id);
          return row === undefined
            ? { _tag: "Gone" as const, error: UiError.unexpected(404) }
            : { _tag: "Found" as const, revision: row.revision, body: row.body };
        }),
      changes: (_workspaceId, cursor, limit, ifNoneMatch) =>
        unreachable(server, () => {
          const page = changes(server, cursor, limit);
          return page._tag === "Page" && page.changes.length === 0 && ifNoneMatch === page.tag
            ? { _tag: "NotModified" as const }
            : page;
        }),
      online: () => client,
      site: () => unreachable(server, () => ({ status: 200, headers: {}, body: new Uint8Array() })),
    }),
  );

export interface Tab {
  readonly engine: Effect.Success<typeof LocalEngineTesting.makeEngine>;
  readonly store: ReturnType<typeof LocalEngineTesting.makeStore>;
  readonly session: ReturnType<typeof LocalEngineTesting.makeSession>;
}

/** One tab on `origin` with the engine built directly (no background fibers). */
const openTab = (
  origin: Origin,
  server: Server,
  clock: TestClock,
  options: { readonly locksAvailable: boolean } = { locksAvailable: true },
) =>
  Effect.gen(function* () {
    const ports = yield* LocalMemory.tab(origin, options);
    const remote = yield* remoteOf(server);
    const layer = Layer.mergeAll(
      ports,
      Layer.succeed(LocalRemote, remote),
      Layer.succeed(LocalClock, clock),
    );
    const scope = yield* Scope.make();
    const engine = yield* LocalEngineTesting.makeEngine.pipe(
      Effect.provide(layer),
      Effect.provideService(Scope.Scope, scope),
    );
    const tab: Tab = {
      engine,
      store: LocalEngineTesting.makeStore(engine),
      session: LocalEngineTesting.makeSession(engine),
    };
    return tab;
  });

export const setup = (options: { readonly locksAvailable: boolean } = { locksAvailable: true }) =>
  Effect.gen(function* () {
    const origin = yield* LocalMemory.makeOrigin;
    const clock = yield* makeTestClock(1_700_000_000_000);
    const server = makeServer();
    const tab = yield* openTab(origin, server, clock, options);
    yield* tab.session.activate(USER);
    return { origin, clock, server, tab };
  });

export const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

const activatePeer = (engine: Tab["engine"], peer: Tab) =>
  Effect.gen(function* () {
    const heard = yield* engine.coordination.notices.pipe(
      Stream.filter((event) => event.store === "activated"),
      Stream.runHead,
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* peer.session.activate(USER);
    const notice = yield* Fiber.join(heard).pipe(Effect.timeout("5 seconds"));
    yield* LocalEngineTesting.onNotice(engine, Option.getOrThrow(notice));
  }).pipe(Effect.scoped, Effect.orDie);

export const Fake = { activatePeer, contactBody, serverPut, serverDelete, openTab } as const;
