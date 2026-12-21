import { afterEach, describe, expect, test } from "bun:test";
import {
  ContactId,
  ContactSnapshot,
  CurrencyCode,
  DocumentId,
  type DocumentView,
  IsoDate,
  IssuerSnapshot,
  MoneyMath,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import { UiError } from "@kvitbit/ui-port/api";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import { act, useEffect } from "react";
import { ApiContext, type ApiRunner, useReloadSignal } from "../../runtime/api-runtime";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { EditorHandoffProvider } from "./editor-handoff";
import { type ScopedEditorHandoff, useEditorHandoff } from "./editor-handoff-context";

const fakeRunner = (origin: string): ApiRunner => ({
  origin,
  credentials: { _tag: "SessionCookie" },
  run: () => Promise.resolve({ _tag: "Err", error: UiError.offline }),
  store: () => Promise.resolve({ _tag: "Err", error: UiError.offline }),
  session: () => Promise.resolve({ _tag: "Err", error: UiError.offline }),
  subscribe: () => () => undefined,
  subscribeStatus: () => () => undefined,
});

const workspaceId = WorkspaceId.make("01937c7a-0000-7000-8000-000000000001");
const otherWorkspaceId = WorkspaceId.make("01937c7a-0000-7000-8000-000000000002");
const docId = DocumentId.make("01937c7a-0000-7000-8000-000000000010");
const money = MoneyMath.make(BigDecimal.fromBigInt(0n), CurrencyCode.make("CZK"));
const sampleDoc = (revision: number): DocumentView => ({
  id: docId,
  kind: "invoice",
  number: null,
  status: "draft",
  locked: false,
  settlement: "unpaid",
  overdue: false,
  revision,
  taxDocument: false,
  contact: ContactSnapshot.make({
    contactId: ContactId.make("01937c7a-0000-7000-8000-000000000020"),
    name: "Klient s.r.o.",
    ico: null,
    dic: null,
    legalForm: null,
    address: { street: null, city: "Praha", postalCode: null, country: "CZ" },
    billingEmails: [],
  }),
  issuer: IssuerSnapshot.make({
    workspaceId,
    name: "Kvitbit s.r.o.",
    ico: null,
    dic: null,
    address: { street: null, city: "Praha", postalCode: null, country: "CZ" },
    registerEntry: null,
    email: null,
    phone: null,
    web: null,
    regime: "vat_payer",
    bankAccount: null,
  }),
  dates: {
    issuedOn: IsoDate.make("2026-11-24"),
    taxableSupplyOn: null,
    dueOn: IsoDate.make("2026-12-08"),
  },
  paymentMethod: "bank_transfer",
  lines: [],
  totals: {
    buckets: [],
    net: money,
    vat: money,
    roundingAdjustment: money,
    gross: money,
    vatCzk: null,
  },
  fx: null,
  statutoryNotes: [],
  paymentQr: null,
  related: [],
  share: null,
  deliveries: [],
});

// biome-ignore lint/style/useComponentExportOnlyModules: Test probe component.
function HandoffProbe({ onValue }: { readonly onValue: (value: ScopedEditorHandoff) => void }) {
  onValue(useEditorHandoff());
  return null;
}

let nextRunId = 0;

// biome-ignore lint/style/useComponentExportOnlyModules: Test probe component.
function ReloadProbe({
  onReload,
  onStart,
  onInterrupt,
  onComplete,
}: {
  readonly onReload: (reload: () => void) => void;
  readonly onStart: (run: number) => void;
  readonly onInterrupt: (run: number) => void;
  readonly onComplete: (run: number) => void;
}) {
  const [fork, reload] = useReloadSignal();
  onReload(reload);
  useEffect(() => {
    const id = ++nextRunId;
    return fork(
      Effect.acquireUseRelease(
        Effect.sync(() => {
          onStart(id);
          return id;
        }),
        () => Effect.never,
        (started) =>
          Effect.sync(() => {
            onInterrupt(started);
          }),
      ).pipe(Effect.tap(() => Effect.sync(() => onComplete(id)))),
    );
  }, [fork, onStart, onInterrupt, onComplete]);
  return null;
}

describe("EditorHandoffProvider and useReloadSignal", () => {
  const root = clientRoot();

  afterEach(async () => {
    await root.render(null);
  });

  test("EditorHandoffProvider scopes one-shot review and document handoffs per ApiRunner", async () => {
    const runnerA = fakeRunner("https://a.test");
    const runnerB = fakeRunner("https://b.test");
    let handoff: ScopedEditorHandoff | undefined;

    await root.render(
      <EditorHandoffProvider>
        <ApiContext.Provider value={runnerA}>
          <HandoffProbe
            onValue={(value) => {
              handoff = value;
            }}
          />
        </ApiContext.Provider>
      </EditorHandoffProvider>,
    );

    const a = handoff;
    if (a === undefined) throw new Error("Missing handoff");
    expect(a.consumeReview("req-1")).toBe(false);
    a.requestReview("req-1");
    expect(a.consumeReview("req-other")).toBe(false);
    expect(a.consumeReview("req-1")).toBe(true);
    // Consumed once.
    expect(a.consumeReview("req-1")).toBe(false);

    const doc = sampleDoc(3);
    a.stageValidatedEdit({ workspaceId, document: doc });
    expect(a.consumeValidatedEdit(otherWorkspaceId, docId)).toBeNull();
    expect(a.consumeValidatedEdit(workspaceId, "other-doc")).toBeNull();
    expect(a.consumeValidatedEdit(workspaceId, docId)).toBe(doc);
    expect(a.consumeValidatedEdit(workspaceId, docId)).toBeNull();

    // Switching ApiRunner isolates pending handoffs from the prior runner.
    a.requestReview("req-2");
    a.stageValidatedEdit({ workspaceId, document: doc });
    await root.render(
      <EditorHandoffProvider>
        <ApiContext.Provider value={runnerB}>
          <HandoffProbe
            onValue={(value) => {
              handoff = value;
            }}
          />
        </ApiContext.Provider>
      </EditorHandoffProvider>,
    );
    expect(handoff?.consumeReview("req-2")).toBe(false);
    expect(handoff?.consumeValidatedEdit(workspaceId, docId)).toBeNull();
  });

  test("EditorHandoff defaults safely when no provider is mounted", async () => {
    const runner = fakeRunner("https://solo.test");
    let handoff: ScopedEditorHandoff | undefined;
    await root.render(
      <ApiContext.Provider value={runner}>
        <HandoffProbe
          onValue={(value) => {
            handoff = value;
          }}
        />
      </ApiContext.Provider>,
    );
    const doc = sampleDoc(1);
    handoff?.requestReview("req-1");
    handoff?.stageValidatedEdit({ workspaceId, document: doc });
    expect(handoff?.consumeReview("req-1")).toBe(false);
    expect(handoff?.consumeValidatedEdit(workspaceId, docId)).toBeNull();
  });

  test("useReloadSignal interrupts in-flight Effect fibers directly on reload and unmount", async () => {
    const started: number[] = [];
    const interrupted: number[] = [];
    const completed: number[] = [];
    let triggerReload: (() => void) | undefined;

    await root.render(
      <ReloadProbe
        onReload={(reload) => {
          triggerReload = reload;
        }}
        onStart={(id) => started.push(id)}
        onInterrupt={(id) => interrupted.push(id)}
        onComplete={(id) => completed.push(id)}
      />,
    );

    await waitForRender({ check: () => started.length === 1, attempts: 50, label: "first start" });
    expect(interrupted).toEqual([]);

    await act(() => {
      triggerReload?.();
    });

    await waitForRender({
      check: () => started.length === 2 && interrupted.length === 1,
      attempts: 50,
      label: "reload interrupted prior fiber and started next",
    });
    expect(interrupted[0]).toBe(started[0]);

    await root.render(null);
    await waitForRender({
      check: () => interrupted.length === 2,
      attempts: 50,
      label: "unmount interrupted active fiber",
    });
    expect(interrupted[1]).toBe(started[1]);
    expect(completed).toEqual([]);
  });
});
