/**
 * Driven-port wiring for `@kvitbit/server` (core-ports 6 & 10):
 * combines all external ports required by `CoreLive` (except `UserDirectory`, which is provided
 * by `PersistenceLive`).
 */
import { generateApiKey } from "@kvitbit/adapters/auth";
import { CnbDaily, MemoryCache } from "@kvitbit/adapters/fx";
import { AresV3 } from "@kvitbit/adapters/registry";
import {
  ApiKeyGenerator,
  type CoreExternalPorts,
  type CoreStore,
  type DocumentsRepo,
  type ImportSessionJobs,
  type UserDirectory,
  type WorkspacesRepo,
} from "@kvitbit/core";
import type { BlobUnavailable } from "@kvitbit/domain/ports";
import type * as Config from "effect/Config";
import * as Effect from "effect/Effect";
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
export {
  deriveInvitationTokenKey,
  deriveShareLinkKey,
  makeBankMailTokensLayer,
  makeInvitationTokensLayer,
  makeShareLinkKeysLayer,
} from "./secrets";

type ServerExternalPorts = Exclude<CoreExternalPorts, UserDirectory>;

const ExchangeRatesLive = MemoryCache.layer.pipe(Layer.provide(CnbDaily.layerFetch));

const PdfSupportingPortsLive = Layer.mergeAll(BlobStorageLive, ShareLinkKeysLive);

export const ApiKeyGeneratorLive: Layer.Layer<ApiKeyGenerator> = Layer.succeed(
  ApiKeyGenerator,
  ApiKeyGenerator.of({
    generate: Effect.sync(generateApiKey),
  }),
);

/**
 * Live driven-port layer for `apps/server` (`main.ts` and `worker.ts`), plus the push and
 * webhook ports.
 * Requires `BootRuntimeConfig`, `SqlClient`, `WorkflowEngine`, and the persistence ports needed
 * by PDF rendering (`CoreStore`, `DocumentsRepo`, `WorkspacesRepo`).
 */
export const CoreExternalPortsLive: Layer.Layer<
  ServerExternalPorts | ImportSessionJobs,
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
  ApiKeyGeneratorLive,
  PdfRenderersLive.pipe(Layer.provide(PdfSupportingPortsLive)),
  WorkflowStartersLive,
  AddressBookPortsLive,
);
