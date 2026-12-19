/**
 * `WorkspacesLive`: the domain `Workspaces` service (core-ports 4.1) over `WorkspacesRepo`,
 * `NumberingSeries`, `UserDirectory`, `RegistryLookup`, `BlobStorage` and the narrow ports in
 * ./ports.ts. Composes the cohesive area modules (`lifecycle`, `settings`, `bankAccounts`,
 * `series`, `branding`, `members`).
 */

import { Workspaces } from "@kvitbit/domain/contract";
import { BlobStorage } from "@kvitbit/domain/ports";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { orUnavailable } from "../../shared/errors";
import { IdGenerator } from "../../shared/ids";
import { CoreStore } from "../../store/CoreStore";
import { Alerts } from "../notifications/emit";
import { NumberingSeries } from "../numbering/service";
import { removeBankAccount, saveBankAccount } from "./bankAccounts";
import {
  brandingImage,
  brandingKey,
  previewBranding,
  removeBrandingImage,
  setBrandingImage,
} from "./branding";
import { close, create, enter, listMine, lookupCompany, recordAccessEvent } from "./lifecycle";
import {
  acceptInvitation,
  invitations,
  invite,
  leave,
  members,
  peekInvitation,
  resendInvitation,
  revokeInvitation,
  setRole,
  transferOwnership,
} from "./members";
import {
  BankAccountReferences,
  BankMailFeedRevoker,
  BrandingPreview,
  InvitationDelivery,
  InvitationTokens,
  UserDirectory,
} from "./ports";
import { RegistryLookup } from "./registry";
import { WorkspacesRepo } from "./repo";
import { configureSeries, listSeries } from "./series";
import { readCurrent, updateIssuingEntity, updateSettings } from "./settings";
import { MemberCallerSchema, type WorkspaceServices, type WorkspacesImpl } from "./support";

export { brandingKey, MemberCallerSchema, type WorkspacesImpl };

const bindWorkspaceOperation =
  (services: WorkspaceServices) =>
  <Args extends ReadonlyArray<unknown>, A, E>(
    operation: (
      services: WorkspaceServices,
      ...args: Args
    ) => Effect.Effect<A, E, CoreStore | IdGenerator>,
  ) =>
  (...args: Args) =>
    operation(services, ...args).pipe(Effect.provideContext(services.context), orUnavailable);

export const makeWorkspaces = Effect.gen(function* () {
  const repo = yield* WorkspacesRepo;
  const series = yield* NumberingSeries;
  const directory = yield* UserDirectory;
  const registry = yield* RegistryLookup;
  const blobs = yield* BlobStorage;
  const delivery = yield* InvitationDelivery;
  const tokens = yield* InvitationTokens;
  const preview = yield* BrandingPreview;
  const references = yield* BankAccountReferences;
  const feedRevoker = yield* Effect.serviceOption(BankMailFeedRevoker);
  const alerts = yield* Alerts;
  const store = yield* CoreStore;
  // Only the store and ids: the build-time context may hold per-request services, and providing
  // them per call would override the caller's own.
  const buildContext = yield* Effect.context<CoreStore | IdGenerator>();
  const context = Context.pick(CoreStore, IdGenerator)(buildContext);

  const bind = bindWorkspaceOperation({
    repo,
    series,
    directory,
    registry,
    blobs,
    delivery,
    tokens,
    preview,
    references,
    feedRevoker,
    alerts,
    store,
    context,
  });
  const impl: WorkspacesImpl = {
    create: bind(create),
    listMine: bind(listMine),
    enter: bind(enter),
    acceptInvitation: bind(acceptInvitation),
    lookupCompany: bind(lookupCompany),
    peekInvitation: bind(peekInvitation),
    current: bind(readCurrent),
    updateIssuingEntity: bind(updateIssuingEntity),
    updateSettings: bind(updateSettings),
    saveBankAccount: bind(saveBankAccount),
    removeBankAccount: bind(removeBankAccount),
    configureSeries: bind(configureSeries),
    listSeries: bind(listSeries),
    setBrandingImage: bind(setBrandingImage),
    brandingImage: bind(brandingImage),
    removeBrandingImage: bind(removeBrandingImage),
    previewBranding: bind(previewBranding),
    members: bind(members),
    invitations: bind(invitations),
    invite: bind(invite),
    resendInvitation: bind(resendInvitation),
    revokeInvitation: bind(revokeInvitation),
    setRole: bind(setRole),
    leave: bind(leave),
    transferOwnership: bind(transferOwnership),
    close: bind(close),
    recordAccessEvent: bind(recordAccessEvent),
  };
  return impl;
});

/**
 * The live `Workspaces` service. Requires CoreStore | IdGenerator | WorkspacesRepo |
 * NumberingSeries | UserDirectory | RegistryLookup | BlobStorage | InvitationDelivery |
 * InvitationTokens | BrandingPreview | BankAccountReferences | Alerts.
 */
export const WorkspacesLive: Layer.Layer<Workspaces, never, WorkspacesRequirements> = Layer.effect(
  Workspaces,
  makeWorkspaces,
);

export type WorkspacesRequirements =
  | CoreStore
  | IdGenerator
  | WorkspacesRepo
  | NumberingSeries
  | UserDirectory
  | RegistryLookup
  | BlobStorage
  | InvitationDelivery
  | InvitationTokens
  | BrandingPreview
  | BankAccountReferences
  | Alerts;
