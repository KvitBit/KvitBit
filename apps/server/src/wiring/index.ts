/**
 * Driven-port wiring for `@kvitbit/server` (core-ports 6 & 10):
 * combines all external ports required by `CoreLive` (except `UserDirectory`, which is provided
 * by `PersistenceLive`).
 */
import { generateApiKey } from "@kvitbit/adapters/auth";
import {
  ApiKeyGenerator,
  type CoreExternalPorts,
  type UserDirectory,
  type WebhookSecretGenerator,
} from "@kvitbit/core";
import type {
  BlobUnavailable,
  PushSender,
  PushTokenCipher,
  WebhookSecretCipher,
  WebhookSender,
} from "@kvitbit/domain/ports";
import type * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as WorkflowEngine from "effect/workflow/WorkflowEngine";
import { AddressBookPortsLive } from "./addressBooks";
import { BlobStorageLive } from "./blob";
import { DeliveryEmailRendererLive } from "./delivery-email";
import { EmailSenderLive } from "./email";
import { ExchangeRatesLive } from "./fx";
import { PdfRenderersLive } from "./pdf";
import { PushPortsLive } from "./push";
import { CompanyRegistryLive } from "./registry";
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
 * Requires only `SqlClient` (for `ExchangeRates` SQL cache) and `WorkflowEngine` (for workflow starters).
 */
export const CoreExternalPortsLive: Layer.Layer<
  | ServerExternalPorts
  | PushSender
  | PushTokenCipher
  | WebhookSender
  | WebhookSecretCipher
  | WebhookSecretGenerator,
  Config.ConfigError | BlobUnavailable | KeyDerivationError,
  SqlClient.SqlClient | WorkflowEngine.WorkflowEngine
> = Layer.mergeAll(
  CompanyRegistryLive,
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
