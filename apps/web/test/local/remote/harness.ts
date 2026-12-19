import { DocumentView } from "@kvitbit/domain";
import { LocalRemoteLive, SiteOrigin, withIfNoneMatch } from "@kvitbit/local-adapters/remote";
import { layer as apiLayer, sessionCookie } from "@kvitbit/ui-port/api/transport";
import { type Intent, type IntentKind, LocalRemote } from "@kvitbit/ui-port/local";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export const BASE = "https://app.kvitbit.test";
export const WS = "0193a000-0000-7000-8000-000000000100";
export const USER = "0193a000-0000-7000-8000-000000000001";
export const CONTACT = "0193a000-0000-7000-8000-000000000201";
export const DOC = "0193a000-0000-7000-8000-000000000602";
export const KEY = "0193a000-0000-7000-8000-00000000abcd";

/** One request the mock fetch saw. */
export interface Recorded {
  readonly url: URL;
  readonly method: string;
  readonly headers: Headers;
  readonly body: string | null;
  readonly init: RequestInit | undefined;
}

export type Responder = (request: Recorded) => Response | Promise<Response>;

export const json =
  (status: number) =>
  (body: Schema.Json, headers: Record<string, string> = {}): Response =>
    Response.json(body, { status, headers: { "content-type": "application/json", ...headers } });

/** A recording `fetch` for FetchHttpClient: no network, one scripted response per call. */
export const mockFetch = (respond: Responder) => {
  const calls: Array<Recorded> = [];
  const record = (url: URL, init: RequestInit | undefined) => (body: string | null) => {
    const recorded = {
      url,
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body,
      init,
    };
    calls.push(recorded);
    return respond(recorded);
  };
  const fetch: typeof globalThis.fetch = Object.assign(
    (input: string | URL | Request, init?: RequestInit) =>
      Effect.runPromise(
        Effect.promise(() => {
          const recorded = record(
            new URL(input instanceof Request ? input.url : String(input)),
            init,
          );
          return init?.body === undefined || init.body === null
            ? Promise.resolve(recorded(null))
            : new Response(init.body).text().then(recorded);
        }),
      ),
    { preconnect: () => undefined },
  );
  return { calls, fetch };
};

const transport = apiLayer({
  baseUrl: BASE,
  credentials: sessionCookie,
  acceptLanguage: () => "cs",
  transformClient: withIfNoneMatch,
}).pipe(Layer.provideMerge(FetchHttpClient.layer));

/** Runs `f` against LocalRemoteLive over the real typed client and a scripted fetch. */
export const withRemote = (respond: Responder) => {
  const mock = mockFetch(respond);
  const run = <A, E>(f: (remote: LocalRemote["Service"]) => Effect.Effect<A, E>) =>
    Effect.runPromise(
      LocalRemote.use(f).pipe(
        Effect.provide(LocalRemoteLive().pipe(Layer.provide(transport))),
        Effect.provideService(FetchHttpClient.Fetch, mock.fetch),
        Effect.provideService(SiteOrigin, BASE),
      ),
    );
  return { calls: mock.calls, run };
};

export const intent =
  (kind: IntentKind) =>
  (overrides: Partial<Intent> = {}): Intent => ({
    id: "intent-1",
    kind,
    scope: { _tag: "Workspace", userId: USER, workspaceId: WS },
    aggregate: "workspace",
    target: null,
    requestKey: KEY,
    expectedRevision: 3,
    payload: {},
    attempts: 0,
    firstSentAt: null,
    createdAt: 0,
    seq: 0,
    state: { _tag: "Queued" },
    ...overrides,
  });

export const contactJson = {
  id: CONTACT,
  roles: ["customer"],
  name: "Acme s.r.o.",
  ico: null,
  dic: null,
  legalForm: null,
  address: { street: null, city: null, postalCode: null, country: "CZ" },
  billingEmails: [],
  phone: null,
  note: null,
  defaults: {},
  registryFetchedAt: null,
  archived: false,
  revision: 4,
};

const bd = (n: number) => BigDecimal.fromBigInt(BigInt(n));
const money = (n: number) => ({ amount: bd(n), currency: "CZK" as const });

const party = {
  name: "Novák Design s.r.o.",
  ico: "14285714",
  dic: "CZ14285714",
  address: { street: "Křižíkova 34", city: "Praha 8", postalCode: "186 00", country: "CZ" },
};

/** A draft proforma as the server encodes it. */
export const documentJson: Schema.Json = Effect.runSync(
  Schema.decodeEffect(DocumentView)({
    id: DOC,
    kind: "proforma",
    number: null,
    status: "draft",
    locked: false,
    settlement: "unpaid",
    overdue: false,
    revision: 6,
    taxDocument: false,
    contact: {
      contactId: CONTACT,
      ...party,
      legalForm: "s.r.o.",
      billingEmails: [],
    },
    issuer: {
      workspaceId: WS,
      ...party,
      registerEntry: null,
      email: null,
      phone: null,
      web: null,
      regime: "vat_payer",
      bankAccount: null,
    },
    dates: { issuedOn: "2026-11-01", taxableSupplyOn: null, dueOn: "2026-11-15" },
    paymentMethod: "bank_transfer",
    lines: [],
    totals: {
      buckets: [],
      net: money(0),
      vat: money(0),
      roundingAdjustment: money(0),
      gross: money(0),
      vatCzk: null,
    },
    fx: null,
    statutoryNotes: [],
    paymentQr: null,
    related: [],
    share: null,
    deliveries: [],
  }).pipe(Effect.flatMap(Schema.encodeEffect(Schema.toCodecJson(DocumentView)))),
);
