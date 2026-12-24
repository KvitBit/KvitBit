import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { ImportReplacePreview, ImportSessionView } from "@kvitbit/api-contract";
import {
  type ImportSessionSummaryValue,
  pendingImportStorageKey,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { act, type ReactNode } from "react";
import { Animated, AppState, type AppStateStatus, BackHandler } from "react-native";
import {
  type KeyValueStorage,
  KeyValueStorageContext,
  makeKeyValueStorage,
} from "../../platform/key-value-storage";
import { ApiProvider } from "../../runtime/api-provider-view";
import { makeAuthFetch } from "../../session/auth-http";
import { type Session, SessionContext } from "../../session/session-context";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { installImportFilesStandIn } from "../../testing/expo-modules-stand-in";
import { expoRouterStandIn, installExpoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import {
  allIssueTagsFixture,
  contactId,
  docId,
  expenseId,
  isoDate,
  makeCompletedSession,
  makeSessionSummary,
  makeSessionView,
  money,
  sampleAmbiguousPayment,
  sampleInspectResult,
  sampleInvalidDate,
  sampleLossyResult,
  sampleNumberTaken,
  samplePossibleDuplicate,
  sampleReplacePreviewOk,
  sampleReplacePreviewWrong,
  sampleSavedNumber,
  sampleUnreadableFile,
  sampleUnsupported,
  TEST_WORKSPACE,
} from "./import-session.test-utils";

const routerPushCalls: string[] = [];
const routerReplaceCalls: string[] = [];
const routerNavigateCalls: string[] = [];

installExpoRouterStandIn(() => ({
  ...expoRouterStandIn(),
  router: {
    back: () => undefined,
    canGoBack: () => false,
    push: (href: string) => {
      routerPushCalls.push(href);
    },
    replace: (href: string) => {
      routerReplaceCalls.push(href);
    },
    navigate: (href: string) => {
      routerNavigateCalls.push(href);
    },
  },
}));

const xmlFile = { name: "invoices.xml", content: "<export/>" };
const csvFile = { name: "summary.csv", content: "number,total" };
const replacementFile = { name: "invoices-dec.xml", content: "<export fixed='1'/>" };
let nextPickedFile = xmlFile;
let nextReplacementFile: typeof xmlFile | null = replacementFile;

installImportFilesStandIn({
  pickImportFiles: () =>
    Effect.succeed([{ ...nextPickedFile, uri: `file:///cache/${nextPickedFile.name}` }]),
  pickReplacementFile: () =>
    Effect.succeed(
      nextReplacementFile === null
        ? null
        : { ...nextReplacementFile, uri: `file:///cache/${nextReplacementFile.name}` },
    ),
});

type JsonValue = Schema.Json;
const decodeJson = Schema.decodeUnknownOption(Schema.Json);
const SESSION_PATH_RE = /^\/api\/v1\/workspaces\/[^/]+\/imports\/sessions\/([^/]+)(?:\/(.*))?$/;

interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly body: JsonValue | null;
}

const requests: RecordedRequest[] = [];
let sessionsList: readonly ImportSessionSummaryValue[] = [];
let sessionById = new Map<string, ImportSessionView>();
let onInspect: (() => Response | Promise<Response>) | null = null;
let onStartSession: ((body: JsonValue | null) => Response | Promise<Response>) | null = null;
let onGetSession: ((sessionId: string) => Response | Promise<Response>) | null = null;
let onCheckSession: ((body: JsonValue | null) => Response | Promise<Response>) | null = null;
let onResolveSession: ((body: JsonValue | null) => Response | Promise<Response>) | null = null;
let onPreviewFile: ((body: JsonValue | null) => Response | Promise<Response>) | null = null;
let onReplaceFile: ((body: JsonValue | null) => Response | Promise<Response>) | null = null;
let onAbandonSession: ((body: JsonValue | null) => Response | Promise<Response>) | null = null;
let onAcknowledgeSession: ((sessionId: string) => Response | Promise<Response>) | null = null;

const encodeSessionJson = Schema.encodeEffect(Schema.toCodecJson(ImportSessionView));
const encodeReplacePreviewJson = Schema.encodeEffect(Schema.toCodecJson(ImportReplacePreview));
const jsonSession = (session: ImportSessionView) =>
  Response.json(Effect.runSync(encodeSessionJson(session)));
const jsonReplacePreview = (preview: typeof ImportReplacePreview.Type) =>
  Response.json(Effect.runSync(encodeReplacePreviewJson(preview)));

const BASE = `/api/v1/workspaces/${TEST_WORKSPACE.id}/imports`;

const server = Bun.serve({
  port: 0,
  fetch: async (req) => {
    const url = new URL(req.url);
    const path = url.pathname;
    const rawBody = req.method === "GET" ? null : await req.json().catch(() => null);
    const body = rawBody === null ? null : Option.getOrNull(decodeJson(rawBody));
    requests.push({ method: req.method, path, body });

    if (path === `${BASE}/inspect` && req.method === "POST") {
      if (onInspect !== null) return onInspect();
      return Response.json(sampleInspectResult);
    }
    if (path === `${BASE}/sessions` && req.method === "GET") {
      return Response.json(sessionsList);
    }
    if (path === `${BASE}/sessions` && req.method === "POST") {
      if (onStartSession !== null) return onStartSession(body);
      const created = makeSessionView({
        id: "sess-created",
        state: "running",
        open: [],
        issues: 0,
      });
      sessionById.set(created.id, created);
      return jsonSession(created);
    }
    const sessionMatch = SESSION_PATH_RE.exec(path);
    if (sessionMatch !== null) {
      const sessionId = sessionMatch[1] ?? "";
      const rest = sessionMatch[2] ?? "";
      if (rest === "" && req.method === "GET") {
        if (onGetSession !== null) return onGetSession(sessionId);
        const found = sessionById.get(sessionId);
        return found === undefined
          ? Response.json(
              { _tag: "NotFound", entity: "import_session", id: sessionId },
              { status: 404 },
            )
          : jsonSession(found);
      }
      if (rest === "check" && req.method === "POST") {
        if (onCheckSession !== null) return onCheckSession(body);
        return Response.json({ results: [] });
      }
      if (rest === "resolve" && req.method === "POST") {
        if (onResolveSession !== null) return onResolveSession(body);
        const done = makeCompletedSession();
        sessionById.set(sessionId, done);
        return jsonSession(done);
      }
      if (Str.endsWith("/preview")(rest) && req.method === "POST") {
        if (onPreviewFile !== null) return onPreviewFile(body);
        return jsonReplacePreview(sampleReplacePreviewOk);
      }
      if (Str.endsWith("/replace")(rest) && req.method === "POST") {
        if (onReplaceFile !== null) return onReplaceFile(body);
        const done = makeCompletedSession();
        sessionById.set(sessionId, done);
        return jsonSession(done);
      }
      if (rest === "abandon" && req.method === "POST") {
        if (onAbandonSession !== null) return onAbandonSession(body);
        const abandoned = makeSessionView({
          id: sessionId,
          state: "abandoned",
          openUntil: null,
          closedAt: "2026-12-20T16:00:00.000Z",
          open: [],
          files: [],
        });
        sessionById.set(sessionId, abandoned);
        return jsonSession(abandoned);
      }
      if (rest === "acknowledge" && req.method === "POST") {
        if (onAcknowledgeSession !== null) return onAcknowledgeSession(sessionId);
        sessionsList = Arr.filter(sessionsList, (entry) => entry.id !== sessionId);
        return new Response(null, { status: 204 });
      }
    }
    return new Response("Not Found", { status: 404 });
  },
});

afterAll(() => server.stop(true));

const { ImportWizard } = await import("./import-wizard");

const root = clientRoot();

const makeMemoryStorage = () => {
  const data = new Map<string, string>();
  const storage = makeKeyValueStorage({
    getItem: (key) => Promise.resolve(data.get(key) ?? null),
    setItem: (key, value) => {
      data.set(key, value);
      return Promise.resolve();
    },
    removeItem: (key) => {
      data.delete(key);
      return Promise.resolve();
    },
  });
  return { data, storage };
};

const makeSession = (userId = "user-mobile-a"): Session => ({
  state: {
    status: "signed-in",
    user: { id: userId, email: `${userId}@acme.test`, name: userId, emailVerified: true },
    token: null,
  },
  origin: server.url.origin,
  auth: makeAuthFetch(server.url.origin, () => null),
  signedIn: () => Promise.resolve(true),
  refresh: () => Promise.resolve(),
  clear: () => Promise.resolve(),
});

// biome-ignore lint/style/useComponentExportOnlyModules: Test fixture wrapper.
function MobileImportHost({
  children,
  storage,
  userId = "user-mobile-a",
}: {
  readonly children: ReactNode;
  readonly storage: KeyValueStorage;
  readonly userId?: string;
}) {
  return (
    <TestProviders locale="en" storage={storage}>
      <KeyValueStorageContext.Provider value={storage}>
        <SessionContext.Provider value={makeSession(userId)}>
          <ApiProvider token={null} origin={server.url.origin}>
            <WorkspaceProvider
              workspace={TEST_WORKSPACE}
              workspaces={[TEST_WORKSPACE]}
              reload={() => undefined}
            >
              {children}
            </WorkspaceProvider>
          </ApiProvider>
        </SessionContext.Provider>
      </KeyValueStorageContext.Provider>
    </TestProviders>
  );
}

const reactProp = (node: Element, name: string): unknown => {
  const keys = Arr.filter(Reflect.ownKeys(node), Predicate.isString);
  return Option.match(Arr.findFirst(keys, Str.startsWith("__reactProps")), {
    onNone: () => undefined,
    onSome: (key) => {
      const props: unknown = Reflect.get(node, key);
      return props instanceof Object ? Reflect.get(props, name) : undefined;
    },
  });
};

const pressableNodes = () => Array.from(root.container().querySelectorAll("pressable"));

const findPressableByText = (text: string): Element | undefined =>
  Option.getOrUndefined(
    Arr.findFirst(pressableNodes(), (node) => Str.includes(text)(node.textContent ?? "")),
  );

const findPressableByLabel = (label: string): Element | undefined =>
  Option.getOrUndefined(
    Arr.findFirst(pressableNodes(), (node) => reactProp(node, "accessibilityLabel") === label),
  );

const findByTestId = (testId: string): Element | undefined =>
  Option.getOrUndefined(
    Arr.findFirst(
      Array.from(root.container().querySelectorAll("*")),
      (node) => reactProp(node, "testID") === testId,
    ),
  );

const isDisabled = (node: Element): boolean => reactProp(node, "disabled") === true;

const press = async (node: Element | undefined, label = "pressable") => {
  if (node === undefined) throw new Error(`expected ${label} to exist`);
  const onPress = reactProp(node, "onPress");
  if (!Predicate.isFunction(onPress)) throw new Error(`expected ${label} to have onPress`);
  await act(() => {
    onPress();
  });
};

const pressText = async (label: string) => {
  await waitForRender({
    check: () => findPressableByText(label) !== undefined,
    attempts: 200,
    label: `button "${label}"`,
  });
  await press(findPressableByText(label), label);
};

const pressLabel = async (label: string) => {
  await waitForRender({
    check: () => findPressableByLabel(label) !== undefined,
    attempts: 200,
    label: `a11y "${label}"`,
  });
  await press(findPressableByLabel(label), label);
};

const waitForText = (expected: string) =>
  waitForRender({
    check: () => Str.includes(expected)(root.container().textContent ?? ""),
    attempts: 200,
    label: expected,
  });

const changeTextInput = async (testId: string, value: string) => {
  await waitForRender({
    check: () => findByTestId(testId) !== undefined,
    attempts: 200,
    label: `input ${testId}`,
  });
  const node = findByTestId(testId);
  if (node === undefined) throw new Error(`expected input ${testId} to exist`);
  const onChangeText = reactProp(node, "onChangeText");
  if (!Predicate.isFunction(onChangeText)) {
    throw new Error(`expected input ${testId} to have onChangeText`);
  }
  await act(() => {
    onChangeText(value);
  });
};

let hostKey = 0;

const mountWizard = (storage: KeyValueStorage, userId = "user-mobile-a") =>
  root.render(
    <MobileImportHost key={++hostKey} storage={storage} userId={userId}>
      <ImportWizard />
    </MobileImportHost>,
  );

beforeEach(async () => {
  await root.render(null);
  requests.length = 0;
  routerPushCalls.length = 0;
  routerReplaceCalls.length = 0;
  routerNavigateCalls.length = 0;
  sessionsList = [];
  sessionById = new Map();
  onInspect = null;
  onStartSession = null;
  onGetSession = null;
  onCheckSession = null;
  onResolveSession = null;
  onPreviewFile = null;
  onReplaceFile = null;
  onAbandonSession = null;
  onAcknowledgeSession = null;
  nextPickedFile = xmlFile;
  nextReplacementFile = replacementFile;
});

describe("Durable import sessions wizard", () => {
  test("cleans up legacy pending-import storage key on mount and renders unchanged provider picker when no open sessions exist", async () => {
    const { data, storage } = makeMemoryStorage();
    const legacyKey = pendingImportStorageKey({
      userId: "user-mobile-a",
      workspaceId: TEST_WORKSPACE.id,
    });
    data.set(legacyKey, '{"handle":"old-handle"}');

    await mountWizard(storage);

    await waitForRender({
      check: () => !data.has(legacyKey),
      attempts: 100,
      label: "legacy key removed",
    });
    expect(data.has(legacyKey)).toBe(false);
    expect(root.container().textContent).toContain("Choose your current app");
    expect(root.container().textContent).not.toContain("Open imports");
  });

  test("lists open imports above provider picker, supports cold-start resume, and acknowledges expired sessions on leave", async () => {
    const { storage } = makeMemoryStorage();
    const expiredSummary = makeSessionSummary({
      id: "sess-expired",
      state: "expired",
      openUntil: null,
      closedAt: "2027-01-19T14:30:00.000Z",
    });
    const openSummary = makeSessionSummary({ id: "sess-open", state: "review", issues: 2 });
    sessionsList = [openSummary, expiredSummary];
    sessionById.set(
      "sess-expired",
      makeSessionView({
        id: "sess-expired",
        state: "expired",
        openUntil: null,
        closedAt: "2027-01-19T14:30:00.000Z",
        open: [],
        files: [],
        notAdded: [
          {
            item: {
              key: "document:left-1",
              kind: "document",
              number: "FV-2026-070",
              name: "Eva Malá",
              total: money("4200"),
              date: isoDate("2026-12-10"),
            },
            outcome: "not_imported",
            record: null,
          },
        ],
      }),
    );

    await mountWizard(storage);

    await waitForText("Open imports");
    const content = root.container().textContent ?? "";
    expect(content).toContain("Start another import");
    expect(content).toContain("Fakturoid · 2 issues need review");
    expect(content).toContain("Fakturoid · Import closed");

    await pressText("View summary");
    await waitForText("This import has closed");
    expect(root.container().textContent).toContain("There was no activity for 30 days");

    await press(findByTestId("closed-not-imported-toggle"), "view not imported");
    expect(root.container().textContent).toContain("FV-2026-070");

    await pressText("Back to imports");
    await waitForRender({
      check: () => Arr.some(requests, (r) => Str.endsWith("/sess-expired/acknowledge")(r.path)),
      attempts: 100,
      label: "acknowledge called",
    });
    await waitForRender({
      check: () => !Str.includes("Import closed")(root.container().textContent ?? ""),
      attempts: 100,
      label: "expired removed after ack",
    });
  });

  test("failed startSession reuses the exact same requestKey on retry, never generating a blind new key", async () => {
    const { storage } = makeMemoryStorage();
    const seenKeys: string[] = [];
    let attempt = 0;
    onStartSession = (body) => {
      attempt += 1;
      if (Predicate.isObject(body)) {
        const key: unknown = Reflect.get(body, "requestKey");
        if (Predicate.isString(key)) seenKeys.push(key);
      }
      if (attempt === 1) {
        return Response.json(
          {
            _tag: "Unavailable",
            code: "Unavailable",
            message: "Worker busy",
            dependency: "worker",
          },
          { status: 503 },
        );
      }
      return jsonSession(makeSessionView({ id: "sess-started", state: "running", open: [] }));
    };

    await mountWizard(storage);

    await pressLabel("Fakturoid");
    await pressText("Add files");
    await waitForText("invoices.xml");
    await pressText("Continue to preview");
    await waitForText("Ready to import");

    await pressText("Start import");
    await waitForRender({
      check: () =>
        seenKeys.length === 1 && Str.includes("Try again")(root.container().textContent ?? ""),
      attempts: 200,
      label: "startSession failure banner",
    });
    expect(seenKeys).toHaveLength(1);

    await pressText("Start import");
    await waitForText("Importing from Fakturoid");
    expect(seenKeys).toHaveLength(2);
    expect(seenKeys[1]).toBe(seenKeys[0]);
  });

  test("turning off contacts clears payments and blocks Start when the files hold no expenses", async () => {
    const { storage } = makeMemoryStorage();
    await mountWizard(storage);
    await pressLabel("Fakturoid");
    await pressText("Add files");
    await waitForText("invoices.xml");
    await pressText("Continue to preview");
    await waitForText("Ready to import");

    const switchFor = (label: string): Element => {
      const node = Arr.findFirst(
        Array.from(root.container().querySelectorAll("*")),
        (candidate) =>
          reactProp(candidate, "accessibilityLabel") === label &&
          Predicate.isFunction(reactProp(candidate, "onValueChange")),
      );
      return Option.getOrThrow(node);
    };
    expect(reactProp(switchFor("Payments"), "value")).toBe(true);
    const toggle = reactProp(switchFor("Contacts"), "onValueChange");
    if (!Predicate.isFunction(toggle)) throw new Error("expected the Contacts switch to toggle");
    await act(() => {
      toggle(false);
    });
    expect(reactProp(switchFor("Payments"), "value")).toBe(false);
    expect(isDisabled(switchFor("Payments"))).toBe(true);
    const start = findPressableByText("Start import");
    if (start === undefined) throw new Error("expected the Start button");
    expect(isDisabled(start)).toBe(true);

    const toggleBack = reactProp(switchFor("Contacts"), "onValueChange");
    if (!Predicate.isFunction(toggleBack)) throw new Error("expected the Contacts switch");
    await act(() => {
      toggleBack(true);
    });
    expect(reactProp(switchFor("Payments"), "value")).toBe(true);
    const dropDocuments = reactProp(switchFor("Issued documents"), "onValueChange");
    if (!Predicate.isFunction(dropDocuments)) throw new Error("expected the Documents switch");
    await act(() => {
      dropDocuments(false);
    });
    await pressText("Start import");
    await waitForText("Importing from Fakturoid");
    const posted = Arr.findFirst(
      requests,
      ({ method, path }) => method === "POST" && path === `${BASE}/sessions`,
    );
    expect(Option.getOrThrow(posted).body).toMatchObject({
      include: { contacts: true, documents: false, payments: true, expenses: true },
    });
  });

  test("ImportLossyDialog stays mounted through its exit animation when leaving lossy step", async () => {
    const { storage } = makeMemoryStorage();
    nextPickedFile = csvFile;
    onInspect = () => Response.json(sampleLossyResult);

    let pendingFinish: ((result: { finished: boolean }) => void) | undefined;
    const timingSpy = spyOn(Animated, "timing").mockImplementation(() => ({
      start: (done?: (result: { finished: boolean }) => void) => {
        pendingFinish = done;
      },
      stop: () => undefined,
      reset: () => undefined,
    }));
    const parallelSpy = spyOn(Animated, "parallel").mockImplementation(() => ({
      start: (done?: (result: { finished: boolean }) => void) => {
        pendingFinish = done;
      },
      stop: () => undefined,
      reset: () => undefined,
    }));

    try {
      await root.render(
        <MobileImportHost storage={storage}>
          <ImportWizard />
        </MobileImportHost>,
      );

      await pressLabel("Fakturoid");
      await pressText("Add files");
      await waitForText("summary.csv");
      await pressText("Continue to preview");
      await waitForText("Incomplete format");
      await act(() => {
        pendingFinish?.({ finished: true });
      });

      await pressText("Back");
      expect(root.container().querySelector("modal")).not.toBeNull();
      await act(() => {
        pendingFinish?.({ finished: true });
      });
      expect(root.container().querySelector("modal")).toBeNull();
    } finally {
      timingSpy.mockRestore();
      parallelSpy.mockRestore();
    }
  });

  test("resolves NumberTaken (compare + line items + use existing), PossibleDuplicate, SavedWithDifferentNumber (03/03b/03c), and AmbiguousPayment (04/04b/04c)", async () => {
    const { storage } = makeMemoryStorage();
    const session = makeSessionView({
      id: "sess-all",
      open: [
        sampleNumberTaken(),
        samplePossibleDuplicate(),
        sampleSavedNumber({ possibleDuplicate: true }),
        sampleAmbiguousPayment({ overpaysBy: money("5000") }),
      ],
      issues: 4,
    });
    sessionsList = [makeSessionSummary({ id: "sess-all", issues: 4 })];
    sessionById.set("sess-all", session);

    const submittedResolutions: unknown[] = [];
    onCheckSession = () =>
      Response.json({ results: [{ key: "document:saved-58", problem: null }] });
    onResolveSession = (body) => {
      submittedResolutions.push(body);
      return jsonSession(session);
    };

    await mountWizard(storage);

    await waitForText("Review issues");
    await pressText("Review issues");
    await waitForText("Resume on any device until");
    expect(root.container().textContent).toContain("4 issues need review");

    // 02: NumberTaken + expandable line items + UseExisting
    await pressText("Compare invoices");
    await waitForText("Is this the same invoice?");
    await press(findByTestId("compare-lines-toggle"), "compare lines toggle");
    expect(root.container().textContent).toContain("Design sprint");
    await pressText("Use existing invoice and add payment");
    await waitForText("4 issues need review");
    expect(submittedResolutions[0]).toMatchObject({
      revision: 3,
      resolutions: [
        {
          _tag: "UseExisting",
          key: "document:inv-42",
          payments: [
            { key: "payment:p-1", effect: "already_recorded" },
            { key: "payment:p-2", effect: "add" },
          ],
        },
      ],
    });

    // 02b: PossibleDuplicate -> Import as separate invoice
    const compareButtons = Arr.filter(pressableNodes(), (node) =>
      Str.includes("Compare invoices")(node.textContent ?? ""),
    );
    await press(compareButtons[1], "second Compare invoices");
    await waitForText("Import as separate invoice");
    await pressText("Import as separate invoice");
    await waitForText("4 issues need review");
    expect(submittedResolutions[1]).toMatchObject({
      resolutions: [{ _tag: "ImportSeparately", key: "document:inv-dup" }],
    });

    // 03c -> 03 -> 03b: SavedWithDifferentNumber possible duplicate -> review -> change saved number
    await pressText("Review possible duplicate");
    await waitForText("These may be the same invoice");
    await pressText("Decide later");
    await waitForText("4 issues need review");

    await pressText("Review possible duplicate");
    await pressText("Review possible duplicate");
    await waitForText("Keep FV-2026-058");
    await pressText("Change saved number");
    await changeTextInput("saved-number-input", "FV-2026-043");
    await waitForText("Available");
    await pressText("Save new number");
    await waitForText("4 issues need review");
    expect(submittedResolutions[2]).toMatchObject({
      resolutions: [{ _tag: "ChangeSavedNumber", key: "document:saved-58", number: "FV-2026-043" }],
    });

    // 04 -> 04c: AmbiguousPayment nothing preselected, overpayment explicit confirm
    await pressText("Compare payments");
    await waitForText("Is this the same payment?");
    const confirmBefore = findPressableByText("Confirm choice");
    expect(confirmBefore).toBeDefined();
    expect(confirmBefore !== undefined && isDisabled(confirmBefore)).toBe(true);

    await press(findByTestId("payment-choice-separate"), "separate payment choice");
    await waitForText("This will overpay the invoice by");
    await pressText("Record overpayment");
    await waitForText("4 issues need review");
    expect(submittedResolutions[3]).toMatchObject({
      resolutions: [
        {
          _tag: "SeparatePayment",
          key: "payment:amb-1",
          overpaysBy: { currency: "CZK" },
        },
      ],
    });
  });

  test("resolves InvalidField with inline check and bulk preview (05/05b/05c), Unsupported, and UnreadableFile (06/06b/06c), then lands on Summary", async () => {
    const { storage } = makeMemoryStorage();
    const fieldSession = makeSessionView({
      id: "sess-fix",
      open: [sampleInvalidDate(), sampleUnsupported(), sampleUnreadableFile()],
      issues: 3,
    });
    sessionsList = [makeSessionSummary({ id: "sess-fix", issues: 3 })];
    sessionById.set("sess-fix", fieldSession);

    const submittedResolutions: unknown[] = [];
    onCheckSession = () => Response.json({ results: [] });
    onResolveSession = (body) => {
      submittedResolutions.push(body);
      return jsonSession(fieldSession);
    };

    let previewAttempt = 0;
    onPreviewFile = () => {
      previewAttempt += 1;
      return jsonReplacePreview(
        previewAttempt === 1 ? sampleReplacePreviewWrong : sampleReplacePreviewOk,
      );
    };
    onReplaceFile = () =>
      jsonSession(
        makeCompletedSession([
          {
            item: {
              key: "document:inv-42",
              kind: "document",
              number: "FV-2026-042",
              name: "Studio Lípa",
              total: money("12400"),
              date: isoDate("2026-12-01"),
            },
            outcome: "matched",
            record: { document: docId("42") },
          },
          {
            item: {
              key: "contact:c-1",
              kind: "contact",
              number: null,
              name: "Studio Lípa",
              total: null,
              date: null,
            },
            outcome: "matched",
            record: { contact: contactId("1") },
          },
          {
            item: {
              key: "expense:e-1",
              kind: "expense",
              number: "EXP-1",
              name: "Supplier",
              total: money("500"),
              date: isoDate("2026-12-03"),
            },
            outcome: "matched",
            record: { expense: expenseId("1") },
          },
        ]),
      );

    await mountWizard(storage);

    await pressText("Review issues");
    await pressText("Fix date");
    await waitForText("Enter a day from 1 to 30 for November.");
    const submitInvalid = findPressableByText("Import this invoice");
    expect(submitInvalid !== undefined && isDisabled(submitInvalid)).toBe(true);

    // Open DateField -> switch to manual input -> enter 2026-11-30 -> confirm
    await press(findByTestId("field-fix-date"), "date picker trigger");
    await press(findByTestId("field-fix-date-toggle-mode"), "manual date mode");
    await changeTextInput("field-fix-date-manual-input", "2026-11-30");
    await press(findByTestId("field-fix-date-manual-confirm"), "confirm date");
    await waitForText("Only this invoice will use the new date.");

    // Open bulk preview (05b), uncheck one row, and submit remaining 2
    await pressText("Preview bulk fix");
    await waitForText("Preview due date changes");
    await press(findByTestId("bulk-row-document:inv-53"), "uncheck inv-53");
    await waitForText("The unselected invoice will stay in review.");
    await pressText("Import 2 invoices");
    await waitForText("3 issues need review");
    expect(submittedResolutions[0]).toMatchObject({
      resolutions: [
        { _tag: "Edit", key: "document:inv-51", edits: [{ field: "dueOn", value: "2026-11-30" }] },
        { _tag: "Edit", key: "document:inv-52", edits: [{ field: "dueOn", value: "2026-11-30" }] },
      ],
    });

    // Unsupported -> skip item
    await pressText("Review item");
    await waitForText("Item can’t be imported");
    await pressText("Skip item");
    await waitForText("3 issues need review");
    expect(submittedResolutions[1]).toMatchObject({
      resolutions: [{ _tag: "Skip", key: "document:unsup-1" }],
    });

    // UnreadableFile: wrong file (06c) -> valid preview (06b) -> replace -> Summary (09b)
    await pressText("Replace file");
    await waitForText("Replace the invoice file");
    await pressText("Choose replacement file");
    await waitForText("This is a contact export. Choose an invoice file.");
    await pressText("Choose a different file");
    await waitForText("Review replacement file");
    await press(findByTestId("preview-group-ready"), "expand ready items");
    expect(root.container().textContent).toContain("FV-2026-099");
    await pressText("Import 1 item");

    await waitForText("Import complete");
    expect(root.container().textContent).toContain("Not added");
    await pressText("View invoice");
    expect(routerPushCalls[0]).toContain(docId("42"));
    await pressText("Go to invoices");
    expect(routerReplaceCalls.at(-1)).toBe("/w/acme/documents");
  });

  test("stale revision refetches, informs the user, and preserves what they typed", async () => {
    const { storage } = makeMemoryStorage();
    const initial = makeSessionView({
      id: "sess-stale",
      revision: 3,
      open: [sampleSavedNumber()],
      issues: 1,
    });
    const updated = makeSessionView({
      id: "sess-stale",
      revision: 4,
      open: [sampleSavedNumber()],
      issues: 1,
    });
    sessionsList = [makeSessionSummary({ id: "sess-stale", issues: 1 })];
    sessionById.set("sess-stale", initial);

    let resolveAttempts = 0;
    onCheckSession = () =>
      Response.json({ results: [{ key: "document:saved-58", problem: null }] });
    onResolveSession = (body) => {
      resolveAttempts += 1;
      if (resolveAttempts === 1) {
        sessionById.set("sess-stale", updated);
        return Response.json(
          { _tag: "Conflict", reason: "revision_changed", message: "stale" },
          { status: 409 },
        );
      }
      expect(body).toMatchObject({ revision: 4 });
      return jsonSession(makeCompletedSession());
    };

    await mountWizard(storage);

    await pressText("Review issues");
    await pressText("Review number");
    await pressText("Change saved number");
    await changeTextInput("saved-number-input", "FV-2026-099");
    await waitForText("Available");

    await pressText("Save new number");
    await waitForText("This import changed on another device");
    // Input preserves what the person typed!
    const input = findByTestId("saved-number-input");
    expect(input !== undefined ? reactProp(input, "value") : null).toBe("FV-2026-099");

    // Second save sends revision 4 and completes!
    await pressText("Save new number");
    await waitForText("Import complete");
  });

  test("lost reply on resolve refetches before allowing retry; blocks submit if refetch also fails until Reload succeeds", async () => {
    const { storage } = makeMemoryStorage();
    const open = makeSessionView({
      id: "sess-lost",
      revision: 5,
      open: [sampleUnsupported()],
      issues: 1,
    });
    sessionsList = [makeSessionSummary({ id: "sess-lost", issues: 1 })];
    sessionById.set("sess-lost", open);

    let getFailures = 0;
    onResolveSession = () =>
      Response.json({ _tag: "Unavailable", dependency: "db" }, { status: 503 });
    onGetSession = (id) => {
      getFailures += 1;
      // First getSession opens the screen; second is the automatic refetch after failed resolve -> fail it!
      if (getFailures === 2) {
        return Response.json({ _tag: "Unavailable", dependency: "db" }, { status: 503 });
      }
      const found = sessionById.get(id);
      return found === undefined ? new Response("Not Found", { status: 404 }) : jsonSession(found);
    };

    await mountWizard(storage);

    await pressText("Review issues");
    await pressText("Review item");
    await pressText("Skip item");

    // Both resolve and automatic refetch failed -> Reload import shown and Skip button disabled (no blind retry!)
    await waitForText("Reload import");
    const skipBtn = findPressableByText("Skip item");
    expect(skipBtn !== undefined && isDisabled(skipBtn)).toBe(true);

    // Clicking Reload import succeeds and re-enables Skip item
    await pressText("Reload import");
    await waitForRender({
      check: () => {
        const btn = findPressableByText("Skip item");
        return btn !== undefined && !isDisabled(btn);
      },
      attempts: 100,
      label: "Skip re-enabled after reload",
    });
  });

  test("pauses polling in background, refetches immediately on foreground, and tracks checking -> resumed -> match", async () => {
    const { storage } = makeMemoryStorage();
    const listeners = new Set<(state: AppStateStatus) => void>();
    const appStateSpy = spyOn(AppState, "addEventListener").mockImplementation((ev, listener) => {
      const onChange = (status: AppStateStatus) => {
        if (ev === "change") Reflect.apply(listener, undefined, [status]);
      };
      listeners.add(onChange);
      return {
        remove: () => {
          listeners.delete(onChange);
        },
      };
    });

    const checkingSession = makeSessionView({
      id: "sess-poll",
      state: "checking",
      revision: 1,
      settled: 59,
      total: 60,
      open: [],
      issues: 0,
      checking: {
        item: {
          key: "payment:p-check",
          kind: "payment",
          number: "FV-2026-019",
          name: "Studio Lípa",
          total: money("7400"),
          date: isoDate("2026-12-14"),
        },
        document: docId("19"),
        checkedAt: "2026-12-20T14:36:00.000Z",
      },
    });
    const resumedSession = makeSessionView({
      id: "sess-poll",
      state: "running",
      revision: 2,
      settled: 54,
      total: 60,
      open: [],
      issues: 0,
      checking: null,
    });

    sessionsList = [makeSessionSummary({ id: "sess-poll", state: "checking", issues: 0 })];
    sessionById.set("sess-poll", checkingSession);

    try {
      await root.render(
        <MobileImportHost storage={storage}>
          <ImportWizard />
        </MobileImportHost>,
      );

      await pressText("View progress");
      await waitForText("Checking one payment");

      // Background the app
      await act(() => {
        for (const l of listeners) l("background");
      });
      const pollsBeforeForeground = Arr.filter(requests, (r) =>
        Str.endsWith("/sessions/sess-poll")(r.path),
      ).length;

      // Update server to resumed running state and bring app to foreground
      sessionById.set("sess-poll", resumedSession);
      await act(() => {
        for (const l of listeners) l("active");
      });

      await waitForText("Import resumed");
      expect(root.container().textContent).toContain("We confirmed the payment was saved.");
      const pollsAfterForeground = Arr.filter(requests, (r) =>
        Str.endsWith("/sessions/sess-poll")(r.path),
      ).length;
      expect(pollsAfterForeground).toBeGreaterThan(pollsBeforeForeground);

      // A slow answer from before the last change does not bring the old state back.
      sessionById.set("sess-poll", checkingSession);
      for (const status of ["background", "active"] as const) {
        await act(() => {
          for (const l of listeners) l(status);
        });
      }
      await waitForRender({
        check: () =>
          Arr.filter(requests, (r) => Str.endsWith("/sessions/sess-poll")(r.path)).length >
          pollsAfterForeground,
        attempts: 100,
        label: "another poll",
      });
      await act(() => Effect.runPromise(Effect.sleep("20 millis")));
      expect(root.container().textContent).not.toContain("Checking one payment");
    } finally {
      appStateSpy.mockRestore();
    }
  });

  test("Android hardware back walks bulk preview -> issue -> issue list -> imports -> system back, and abandon flows cleanly", async () => {
    const { storage } = makeMemoryStorage();
    const backHandlers: Array<() => boolean | undefined> = [];
    const fireBack = () =>
      Arr.last(backHandlers).pipe(
        Option.map((fn) => fn()),
        Option.getOrUndefined,
      );
    const backSpy = spyOn(BackHandler, "addEventListener").mockImplementation((_ev, listener) => {
      const run = () => listener({ type: "hardwareBackPress", timeStamp: 0 });
      backHandlers.push(run);
      return {
        remove: () => {
          const idx = backHandlers.indexOf(run);
          if (idx >= 0) backHandlers.splice(idx, 1);
        },
      };
    });

    const session = makeSessionView({ id: "sess-back", open: [sampleInvalidDate()], issues: 1 });
    sessionsList = [makeSessionSummary({ id: "sess-back", issues: 1 })];
    sessionById.set("sess-back", session);
    onCheckSession = () => Response.json({ results: [] });

    try {
      await root.render(
        <MobileImportHost storage={storage}>
          <ImportWizard />
        </MobileImportHost>,
      );

      // On choose, hardware back returns false (delegates to system back)
      await waitForText("Open imports");
      expect(fireBack()).toBe(false);

      await pressText("Review issues");
      await waitForText("Resume on any device until");
      expect(root.container().textContent).toContain("1 issue needs review");

      // Open details -> Abandon -> hardware back returns to issue list
      await press(findByTestId("import-details-toggle"), "details toggle");
      await waitForText("imp-ref-mobile-001");
      await pressText("Abandon import");
      await waitForText("Abandon this import?");
      expect(root.container().textContent).not.toContain("files are deleted");

      await act(() => {
        expect(fireBack()).toBe(true);
      });
      await waitForText("1 issue needs review");

      // Enter field fix -> enter bulk preview -> walk back step by step
      await pressText("Fix date");
      await press(findByTestId("field-fix-date"), "date trigger");
      await press(findByTestId("field-fix-date-toggle-mode"), "manual mode");
      await changeTextInput("field-fix-date-manual-input", "2026-11-30");
      await press(findByTestId("field-fix-date-manual-confirm"), "confirm date");
      await pressText("Preview bulk fix");
      await waitForText("Preview due date changes");

      // Bulk preview -> Field fix
      await act(() => {
        expect(fireBack()).toBe(true);
      });
      await waitForText("Fix due date");

      // Field fix -> Issue list
      await act(() => {
        expect(fireBack()).toBe(true);
      });
      await waitForText("1 issue needs review");

      // Issue list -> Choose / Open imports
      await act(() => {
        expect(fireBack()).toBe(true);
      });
      await waitForText("Open imports");
    } finally {
      backSpy.mockRestore();
    }
  });

  test("every ImportIssue tag in the contract is actionable from the overview list with zero dead ends", async () => {
    const { storage } = makeMemoryStorage();
    const allIssues = allIssueTagsFixture();
    const session = makeSessionView({
      id: "sess-tags",
      open: allIssues,
      issues: allIssues.length,
    });
    sessionsList = [makeSessionSummary({ id: "sess-tags", issues: allIssues.length })];
    sessionById.set("sess-tags", session);

    await mountWizard(storage);

    await pressText("Review issues");
    await waitForText("Resume on any device until");
    expect(root.container().textContent).toContain("7 issues need review");

    const rowTestIds = [
      "import-issue-row-document:inv-42",
      "import-issue-row-document:inv-dup",
      "import-issue-row-document:saved-58",
      "import-issue-row-payment:amb-1",
      "import-issue-row-document:inv-51",
      "import-issue-row-document:unsup-1",
      "import-issue-row-file:file-invoices",
    ];
    const openAndReturn = async (rowId: string) => {
      const row = findByTestId(rowId);
      expect(row, `row ${rowId} must render`).toBeDefined();
      const action = row?.querySelector("pressable") ?? undefined;
      await press(action, rowId);
      expect(pressableNodes().length).toBeGreaterThanOrEqual(2);
      await pressLabel("Import issues");
      await waitForText("Resume on any device until");
    };
    await Arr.reduce(rowTestIds, Promise.resolve(), (chain, rowId) =>
      chain.then(() => openAndReturn(rowId)),
    );
  });

  test("checking -> review single AmbiguousPayment shows 07-match focus screen, and abandon finishes in-flight save check before closing", async () => {
    const { storage } = makeMemoryStorage();
    const listeners = new Set<(state: AppStateStatus) => void>();
    const appStateSpy = spyOn(AppState, "addEventListener").mockImplementation((ev, listener) => {
      const onChange = (status: AppStateStatus) => {
        if (ev === "change") Reflect.apply(listener, undefined, [status]);
      };
      listeners.add(onChange);
      return {
        remove: () => {
          listeners.delete(onChange);
        },
      };
    });

    const checkingSession = makeSessionView({
      id: "sess-match",
      state: "checking",
      revision: 1,
      settled: 59,
      total: 60,
      open: [],
      issues: 0,
      checking: {
        item: {
          key: "payment:amb-1",
          kind: "payment",
          number: "FV-2026-019",
          name: "Studio Lípa",
          total: money("7400"),
          date: isoDate("2026-12-14"),
        },
        document: docId("19"),
        checkedAt: "2026-12-20T14:36:00.000Z",
      },
    });
    const singleMatchSession = makeSessionView({
      id: "sess-match",
      state: "review",
      revision: 2,
      settled: 59,
      total: 60,
      issues: 1,
      open: [sampleAmbiguousPayment()],
      checking: null,
    });
    const abandoningSession = makeSessionView({
      id: "sess-match",
      state: "abandoning",
      revision: 3,
      settled: 59,
      total: 60,
      issues: 0,
      open: [],
      checking: null,
    });
    const abandonedSession = makeSessionView({
      id: "sess-match",
      state: "abandoned",
      revision: 4,
      openUntil: null,
      closedAt: "2026-12-20T15:10:00.000Z",
      settled: 59,
      total: 60,
      issues: 0,
      open: [],
      files: [],
    });

    sessionsList = [makeSessionSummary({ id: "sess-match", state: "checking", issues: 0 })];
    sessionById.set("sess-match", checkingSession);
    onAbandonSession = () => {
      sessionById.set("sess-match", abandoningSession);
      return jsonSession(abandoningSession);
    };

    try {
      await mountWizard(storage);
      await pressText("View progress");
      await waitForText("Checking one payment");

      // Background -> foreground transitions checking -> single AmbiguousPayment (07-match)
      await act(() => {
        for (const l of listeners) l("background");
      });
      sessionById.set("sess-match", singleMatchSession);
      await act(() => {
        for (const l of listeners) l("active");
      });
      await waitForText("One payment needs review");
      expect(root.container().textContent).toContain("Possible match in Kvitbit");

      // Open details -> Abandon -> confirm -> abandoning -> foreground -> abandoned (08c)
      await press(findByTestId("import-details-toggle"), "details toggle");
      await pressText("Abandon import");
      await waitForText("Abandon this import?");
      await pressText("Abandon import");
      await waitForText("Closing this import");

      await act(() => {
        for (const l of listeners) l("background");
      });
      sessionById.set("sess-match", abandonedSession);
      await act(() => {
        for (const l of listeners) l("active");
      });
      await waitForText("Import abandoned");
    } finally {
      appStateSpy.mockRestore();
    }
  });

  test("Unsupported item can jump straight to replacing its source file, and NumberTaken can correct its invoice number", async () => {
    const { storage } = makeMemoryStorage();
    const session = makeSessionView({
      id: "sess-actions",
      open: [sampleNumberTaken(), sampleUnsupported()],
      issues: 2,
    });
    sessionsList = [makeSessionSummary({ id: "sess-actions", issues: 2 })];
    sessionById.set("sess-actions", session);

    const resolvedPayloads: unknown[] = [];
    onCheckSession = () => Response.json({ results: [{ key: "document:inv-42", problem: null }] });
    onResolveSession = (body) => {
      resolvedPayloads.push(body);
      return jsonSession(session);
    };

    await mountWizard(storage);
    await pressText("Review issues");
    await waitForText("Resume on any device until");

    // NumberTaken -> Correct invoice number -> check -> save
    await pressText("Compare invoices");
    await pressText("Correct invoice number");
    await changeTextInput("compare-correct-number-input", "FV-2026-999");
    await waitForText("Available");
    await pressText("Save new number");
    await waitForText("Resume on any device until");
    expect(resolvedPayloads[0]).toMatchObject({
      resolutions: [
        {
          _tag: "Edit",
          key: "document:inv-42",
          edits: [{ field: "number", value: "FV-2026-999" }],
        },
      ],
    });

    // Unsupported -> Replace source file -> opens file replacement screen
    await pressText("Review item");
    await pressText("Replace source file");
    await waitForText("Replace the invoice file");
  });
});
