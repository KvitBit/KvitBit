import { expect, test } from "bun:test";
import { Api, EdgeGuard } from "@kvitbit/api-contract";
import { WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as Record from "effect/Record";
import { Analytics } from "../../src/runtime/analytics";
import { productActions } from "../../src/runtime/productActions";
import { captureAnalytics } from "../analytics-fixture";

// These operations need the result, validated request fields or a public identity.
const handlerEvents = [
  "invitations.accept",
  "cliAuth.decide",
  "oauthConsent.decide",
  "myWorkspaces.create",
  "myWorkspaces.provision",
  "team.invite",
  "apiKeys.createApiKey",
  "apiKeys.revokeApiKey",
  "contacts.create",
  "contacts.update",
  "documents.createDraft",
  "documents.issueFromInput",
  "documents.edit",
  "documents.send",
  "documents.issueDraft",
  "shareLinks.create",
  "expenses.attach",
  "reports.taxExport",
];

// Challenges, polling, previews and theme resolution may run without user intent.
const background = [
  "imports.prepare",
  "imports.status",
  "imports.checkSession",
  "imports.previewSessionFile",
  "imports.acknowledgeSession",
  "cliAuth.start",
  "cliAuth.poll",
  "themes.resolve",
  "branding.previewPdf",
  "documents.preview",
  "documents.previewSend",
  "documents.previewCorrection",
  "documents.previewFinalInvoice",
  "reports.taxExportPreview",
  "templates.previewUse",
];

test("every write has one analytics policy and mapped events run through the authenticated edge", () => {
  const policies = [...handlerEvents, ...background, ...Record.keys(productActions)];
  expect(new Set(policies).size).toBe(policies.length);
  const missing: string[] = [];
  const known = new Set<string>();
  const mapped = new Set<string>(Record.keys(productActions));
  HttpApi.reflect(Api, {
    onGroup: () => undefined,
    onEndpoint: ({ group, endpoint }) => {
      const key = `${group.identifier}.${endpoint.identifier}`;
      known.add(key);
      if (endpoint.method !== "GET" && !policies.includes(key)) missing.push(key);
      if (mapped.has(key) && !endpoint.middlewares.has(EdgeGuard)) missing.push(key);
    },
  });
  expect(missing).toEqual([]);
  expect(Arr.filter(policies, (key) => !known.has(key))).toEqual([]);
});

test("product events use a fixed vocabulary and omit request and customer data", async () => {
  const { layer, capture } = captureAnalytics();
  const userId = "01900000-0000-7000-8000-000000000001";
  const workspaceId = WorkspaceId.make("01900000-0000-7000-8000-000000000002");
  const extra = { amount: "250.00", email: "private@example.test", token: "secret" };
  await Effect.runPromise(
    Effect.gen(function* () {
      const analytics = yield* Analytics;
      for (const action of Record.values(productActions)) {
        yield* analytics.capture({
          ...extra,
          event: "product_action",
          action,
          userId,
          workspaceId,
          channel: "web",
        });
      }
      yield* analytics.capture({
        event: "product_action",
        action: "payment_recorded",
        userId: extra.email,
      });
    }).pipe(Effect.provide(layer)),
  );
  expect(capture.mock.calls).toEqual(
    Arr.map(Record.values(productActions), (event) => [
      {
        event,
        distinctId: userId,
        properties: { workspaceId, channel: "web" },
      },
    ]),
  );
});
