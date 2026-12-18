/**
 * Driven-port wiring for `@kvitbit/server` (core-ports 6 & 10):
 * combines all external ports required by `CoreLive` (except `UserDirectory`, which is provided
 * by `PersistenceLive`).
 */
import { CnbDaily, MemoryCache, SqlCache } from "@kvitbit/adapters/fx";
import { AresV3 } from "@kvitbit/adapters/registry";
import type {
  CoreExternalPorts,
  CoreStore,
  DocumentsRepo,
  UserDirectory,
  WorkspacesRepo,
} from "@kvitbit/core";
import type { BlobUnavailable } from "@kvitbit/domain/ports";
import type * as Config from "effect/Config";
import * as Layer from "effect/Layer";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as WorkflowEngine from "effect/workflow/WorkflowEngine";
import type { BootRuntimeConfig } from "../config-contract";
import { AddressBookPortsLive } from "./addressBooks";
import { BlobStorageLive } from "./blob";
import { DeliveryEmailRendererLive } from "./delivery-email";
import { EmailSenderLive } from "./email";
import { PdfRenderersLive } from "./pdf";
import { PushPortsLive } from "./push";
import {
  BankMailTokensLive,
  InvitationTokensLive,
  type KeyDerivationError,
  ShareLinkKeysLive,
} from "./secrets";
import { WebhookPortsLive } from "./webhook";
import { WorkflowStartersLive } from "./workflows";

export { makeBlobStorageLayer } from "./blob";
export type { EmailWiringConfig } from "./config";
export { EmailWiringConfigSchema } from "./config";
export { EmailSenderLive, makeEmailSenderLayer, parseSmtpUrl } from "./email";
export { documentViewToRenderModel, makePdfRenderersLayer } from "./pdf";
export { makePushLayers, PushPortsLive } from "./push";
export {
  deriveBankMailTokenKey,
  deriveInvitationTokenKey,
  deriveShareLinkKey,
  makeBankMailTokensLayer,
  makeInvitationTokensLayer,
  makeShareLinkKeysLayer,
} from "./secrets";
export { makeWebhookLayers, WebhookPortsLive } from "./webhook";

type ServerExternalPorts = Exclude<CoreExternalPorts, UserDirectory>;

const ExchangeRatesLive = MemoryCache.layer.pipe(
  Layer.provide(SqlCache.layer),
  Layer.provide(CnbDaily.layerFetch),
);

const PdfSupportingPortsLive = Layer.mergeAll(BlobStorageLive, ShareLinkKeysLive);

/**
 * Live driven-port layer for `apps/server` (`main.ts` and `worker.ts`), plus the push and
 * webhook ports.
 * Requires `BootRuntimeConfig`, `SqlClient`, `WorkflowEngine`, and the persistence ports needed
 * by PDF rendering (`CoreStore`, `DocumentsRepo`, `WorkspacesRepo`).
 */
export const CoreExternalPortsLive: Layer.Layer<
  ServerExternalPorts,
  Config.ConfigError | BlobUnavailable | KeyDerivationError,
  | BootRuntimeConfig
  | SqlClient.SqlClient
  | WorkflowEngine.WorkflowEngine
  | CoreStore
  | DocumentsRepo
  | WorkspacesRepo
> = Layer.mergeAll(
  AresV3.layer,
  ExchangeRatesLive,
  EmailSenderLive,
  DeliveryEmailRendererLive,
  PushPortsLive,
  WebhookPortsLive,
  PdfSupportingPortsLive,
  InvitationTokensLive,
  BankMailTokensLive,
  PdfRenderersLive.pipe(Layer.provide(PdfSupportingPortsLive)),
  WorkflowStartersLive,
  AddressBookPortsLive,
);
