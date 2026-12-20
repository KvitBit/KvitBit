import { AddressBooks, makeRequestOutcome, Webhooks } from "@kvitbit/core";
import {
  BankMovements,
  Contacts,
  Documents,
  Expenses,
  Payments,
  PriceList,
  PublicShareLinks,
  Reports,
  TaxProfiles,
  Templates,
  Workspaces,
} from "@kvitbit/domain/contract";
import { RequestOutcome } from "@kvitbit/domain/ports";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { captureWorkspaceOperation } from "../http/edge/productAnalytics";
import { ImportActivity } from "../imports/coordinator";
import { makeImportOperations } from "../imports/service";
import { Analytics } from "../runtime/analytics";
import { buildDocumentsJsonOps } from "./documents";
import { buildRecordsJsonOps, buildRecordsUploadOps } from "./records";
import { buildReportingDownloadOps, buildReportingJsonOps } from "./reporting";
import { responseError } from "./runtime";
import { CoreOperations } from "./types";
import { buildWebhookJsonOps } from "./webhooks";
import {
  buildWorkspaceDownloadOps,
  buildWorkspaceJsonOps,
  buildWorkspaceUploadOps,
} from "./workspace";

export type CoreOperationsRequirements =
  | Workspaces
  | Contacts
  | PriceList
  | Payments
  | Expenses
  | Templates
  | Documents
  | PublicShareLinks
  | BankMovements
  | Reports
  | AddressBooks
  | TaxProfiles
  | Webhooks
  | Analytics
  | SqlClient.SqlClient;

/**
 * Unified in-process typed operation catalog for MCP tools and signed file transfers,
 * eliminating loopback HTTP dispatch to `https://internal.kvitbit.invalid`.
 */
export const CoreOperationsLive: Layer.Layer<CoreOperations, never, CoreOperationsRequirements> =
  Layer.effect(
    CoreOperations,
    Effect.gen(function* () {
      const workspaces = yield* Workspaces;
      const contacts = yield* Contacts;
      const priceList = yield* PriceList;
      const payments = yield* Payments;
      const expenses = yield* Expenses;
      const templates = yield* Templates;
      const documents = yield* Documents;
      const shareLinks = yield* PublicShareLinks;
      const bankMovements = yield* BankMovements;
      const reports = yield* Reports;
      const addressBooks = yield* AddressBooks;
      const taxProfiles = yield* TaxProfiles;
      const webhooks = yield* Webhooks;
      const sql = yield* SqlClient.SqlClient;
      const digest = yield* Digest.Digest;
      const analytics = yield* Analytics;

      const imports = makeImportOperations({ sql, contacts, documents, payments, expenses });

      const jsonOps = new Map([
        ...buildWorkspaceJsonOps({ workspaces, sql, analytics, digest }),
        ...buildRecordsJsonOps({ contacts, priceList, payments, expenses, templates, analytics }),
        ...buildDocumentsJsonOps({ documents, shareLinks, bankMovements, analytics }),
        ...buildReportingJsonOps({
          reports,
          imports,
          addressBooks,
          taxProfiles,
          analytics,
        }),
        ...buildWebhookJsonOps({ webhooks }),
      ]);

      const downloadOps = new Map([
        ...buildWorkspaceDownloadOps({ workspaces }),
        ...buildReportingDownloadOps({ reports, analytics }),
      ]);

      const uploadOps = new Map([
        ...buildWorkspaceUploadOps({ workspaces }),
        ...buildRecordsUploadOps({ expenses, analytics }),
      ]);

      return CoreOperations.of({
        invoke: Effect.fn("CoreOperations.invoke")(function* (operationId, input) {
          const op = jsonOps.get(operationId);
          if (op === undefined) return yield* responseError();
          const outcome = yield* makeRequestOutcome;
          const activity = { committed: false };
          const { status, body } = yield* op(input).pipe(
            Effect.provideService(RequestOutcome, outcome),
            Effect.provideService(ImportActivity, activity),
          );
          yield* captureWorkspaceOperation({
            key: operationId,
            principal: input.principal,
            workspaceId: input.caller.workspaceId,
            status,
            analytics,
          }).pipe(
            Effect.provideService(RequestOutcome, outcome),
            Effect.provideService(ImportActivity, activity),
          );
          return body;
        }),
        download: Effect.fn("CoreOperations.download")(function* (operationId, input) {
          const op = downloadOps.get(operationId);
          if (op === undefined) return yield* responseError();
          const outcome = yield* makeRequestOutcome;
          return yield* op(input).pipe(Effect.provideService(RequestOutcome, outcome));
        }),
        upload: Effect.fn("CoreOperations.upload")(function* (operationId, input) {
          const op = uploadOps.get(operationId);
          if (op === undefined) return yield* responseError();
          const outcome = yield* makeRequestOutcome;
          return yield* op(input).pipe(Effect.provideService(RequestOutcome, outcome));
        }),
        hasOperation: (operationId) =>
          jsonOps.has(operationId) || downloadOps.has(operationId) || uploadOps.has(operationId),
      });
    }),
  ).pipe(Layer.provide(Digest.layerWebCrypto));
