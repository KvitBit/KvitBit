import { DocumentId, DocumentView, type Role } from "@kvitbit/domain";
import type { Intent, IntentKind, LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import type { PageCommand } from "../../src/app/commands";
import { DEMO_WORKSPACES, signedIn } from "../support";
import { testRunApi } from "../support/local-store";

export const DOC_ID = Effect.runSync(
  Schema.decodeEffect(DocumentId)("0193a000-0000-7000-8000-000000000602"),
);
const bd = (n: number) => BigDecimal.fromBigInt(BigInt(n));

export const sampleProforma = Effect.runSync(
  Schema.decodeEffect(DocumentView)({
    id: DOC_ID,
    kind: "proforma",
    number: "ZF-2026-0011",
    status: "issued",
    locked: false,
    settlement: "paid",
    overdue: false,
    revision: 3,
    taxDocument: false,
    contact: {
      contactId: "0193a000-0000-7000-8000-000000000201",
      name: "Alza.cz a.s.",
      ico: "27082440",
      dic: "CZ27082440",
      legalForm: "a.s.",
      address: { street: "Jankovcova 53", city: "Praha 7", postalCode: "170 00", country: "CZ" },
      billingEmails: ["fakturace@alza.example.cz"],
    },
    issuer: {
      workspaceId: "0193a000-0000-7000-8000-000000000100",
      name: "Novák Design s.r.o.",
      ico: "14285714",
      dic: "CZ14285714",
      address: { street: "Křižíkova 34", city: "Praha 8", postalCode: "186 00", country: "CZ" },
      registerEntry: "C 351029",
      email: "fakturace@novakdesign.example.cz",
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
      net: { amount: bd(12000), currency: "CZK" },
      vat: { amount: bd(2520), currency: "CZK" },
      roundingAdjustment: { amount: bd(0), currency: "CZK" },
      gross: { amount: bd(14520), currency: "CZK" },
      vatCzk: null,
    },
    fx: null,
    statutoryNotes: [],
    paymentQr: null,
    related: [],
    share: null,
    deliveries: [],
  }),
);

const encodeDocumentJson = Schema.encodeEffect(Schema.toCodecJson(DocumentView));

export const jsonDocument: {
  (status?: number): (doc: DocumentView) => Response;
  (doc: DocumentView, status?: number): Response;
} = Fn.dual(
  (args) => Predicate.isObject(args[0]),
  (doc: DocumentView, status = 200) =>
    Response.json(Effect.runSync(encodeDocumentJson(doc)), {
      status,
      headers: { etag: `"${doc.revision}"` },
    }),
);

export const commandEffect = <Msg>(commands: ReadonlyArray<PageCommand<Msg>> | undefined) => {
  const command = commands?.[0];
  if (commands?.length !== 1 || command?._tag !== "Effect") {
    throw new Error("Expected one Effect command");
  }
  return command.effect;
};

export const runCommand = <Msg>({
  commands,
  fetch,
  store,
}: {
  readonly commands: ReadonlyArray<PageCommand<Msg>> | undefined;
  readonly fetch?: (request: Request) => Response | Promise<Response>;
  /** `LocalStore` members to replace, e.g. a `write` that queues (see `queuingStore`). */
  readonly store?: Partial<LocalStoreService>;
}): Promise<Msg> => {
  const effect = commandEffect(commands).pipe(
    Effect.provide(testRunApi(store === undefined ? {} : { store })),
  );
  return Effect.runPromise(
    fetch === undefined
      ? effect
      : effect.pipe(
          Effect.provideService(
            FetchHttpClient.Fetch,
            Object.assign(
              (input: RequestInfo | URL, init?: RequestInit) =>
                Promise.resolve().then(() => fetch(new Request(input, init))),
              { preconnect: () => undefined },
            ),
          ),
        ),
  );
};

export const sessionWithRole = (role: Role) => ({
  ...signedIn,
  workspaces: Arr.map(DEMO_WORKSPACES, (workspace) => ({ ...workspace, role })),
});

/** An outbox intent as `LocalStore` reports it while it waits to drain. */
export const queuedIntent = ({
  kind,
  targetId,
  id = "intent-1",
  state = { _tag: "Queued" },
}: {
  readonly kind: IntentKind;
  readonly targetId: string | null;
  readonly id?: string;
  readonly state?: Intent["state"];
}): Intent => ({
  id,
  kind,
  scope: { _tag: "Workspace", userId: "user-1", workspaceId: "workspace-1" },
  aggregate: targetId === null ? `pending:${id}` : `document:${targetId}`,
  target: targetId === null ? null : { _tag: "Server", id: targetId },
  requestKey: `key-${id}`,
  expectedRevision: null,
  payload: null,
  attempts: 0,
  firstSentAt: null,
  createdAt: 0,
  seq: 0,
  state,
});

export interface RecordedWrite {
  readonly kind: IntentKind;
  readonly input: unknown;
}

/** A `LocalStore` that is offline for writes: each one is queued and recorded in `writes`. */
export const queuingStore = ({
  writes,
  id = "intent-1",
}: {
  readonly writes: Array<RecordedWrite>;
  readonly id?: string;
}): Partial<LocalStoreService> => ({
  write: (kind, input) =>
    Effect.sync(() => {
      writes.push({ kind, input });
      let target: unknown = null;
      if ("documentId" in input) target = input.documentId;
      else if ("templateId" in input) target = input.templateId;
      return {
        _tag: "Queued" as const,
        intent: queuedIntent({ kind, targetId: Predicate.isString(target) ? target : null, id }),
      };
    }),
});
