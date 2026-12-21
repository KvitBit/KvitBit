/** Workspace administration groups (http-mcp-contracts section 3.5.3). */

import {
  BankAccountId,
  BankAccountInput,
  BankAccountView,
  BrandingImage,
  BrandingPatch,
  DocumentKind,
  ImageRef,
  InvitationId,
  InvitationRole,
  InvitationView,
  IssuingEntityPatch,
  Locale,
  MemberView,
  NumberingSeriesId,
  NumberingSeriesView,
  UserId,
  WorkspaceSettingsPatch,
  WorkspaceView,
} from "@kvitbit/domain/contract";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Schema from "effect/Schema";
import { ApiKeyId } from "../api-key";
import { ApiKeyCreate, ApiKeyCreated, ApiKeyView, BrandingView, ConnectedAppView } from "../edge";
import { PayloadTooLarge, RateLimited, RevisionedEdgeErrors, Unauthorized } from "../edge-errors";
import {
  ConflictHttpError,
  InvalidHttpError,
  NotFoundHttpError,
  UnavailableHttpError,
} from "../error-envelope";
import {
  AcceptedEmpty,
  BrandingImagePayload,
  Created,
  IdempotencyHeaders,
  IfMatchHeaders,
  ImageBytes,
  NoContent,
  PdfBytes,
  Revisioned,
} from "../http";
import { Authentication, EdgeGuard, FreshSession, SessionOnly, WorkspaceMember } from "../security";
import { WorkspaceParams } from "./shared";

/** `Workspaces.configureSeries` input without the id (the id travels in the path). */
export const SeriesInput = Schema.Struct({
  kind: DocumentKind,
  name: Schema.NonEmptyString,
  pattern: Schema.NonEmptyString, // tokens: YYYY YY MM N…; e.g. "YYYY-NNNN"
  nextNumber: Schema.optionalKey(Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1)))),
  isDefault: Schema.optionalKey(Schema.Boolean),
});
export type SeriesInput = typeof SeriesInput.Type;

const CloseWorkspaceInput = Schema.Struct({ confirmName: Schema.String });
const SetRoleInput = Schema.Struct({ role: InvitationRole });
const InviteInput = Schema.Struct({ email: Schema.NonEmptyString, role: InvitationRole });
const TransferOwnershipInput = Schema.Struct({ to: UserId });
export const BrandingPreviewInput = Schema.Struct({
  branding: BrandingPatch,
  kind: DocumentKind,
  language: Locale,
});

const BankAccountParams = { ...WorkspaceParams, bankAccountId: BankAccountId };
const SeriesParams = { ...WorkspaceParams, seriesId: NumberingSeriesId };

export class WorkspaceGroup extends HttpApiGroup.make("workspace")
  .add(
    HttpApiEndpoint.get("current", "/", {
      params: WorkspaceParams,
      success: WorkspaceView,
      error: UnavailableHttpError,
    })
      .annotate(OpenApi.Summary, "Get the workspace")
      .annotate(Revisioned, true),
  )
  .add(
    HttpApiEndpoint.patch("updateIssuingEntity", "/issuing-entity", {
      params: WorkspaceParams,
      headers: IfMatchHeaders,
      payload: IssuingEntityPatch,
      success: WorkspaceView,
      error: [InvalidHttpError, ConflictHttpError, ...RevisionedEdgeErrors, UnavailableHttpError],
    })
      .annotate(OpenApi.Summary, "Update the issuing entity")
      .annotate(Revisioned, true),
  )
  .add(
    HttpApiEndpoint.patch("updateSettings", "/settings", {
      params: WorkspaceParams,
      headers: IfMatchHeaders,
      payload: WorkspaceSettingsPatch,
      success: WorkspaceView,
      error: [InvalidHttpError, ConflictHttpError, ...RevisionedEdgeErrors, UnavailableHttpError],
    })
      .annotate(OpenApi.Summary, "Update workspace settings")
      .annotate(Revisioned, true),
  )
  .add(
    HttpApiEndpoint.get("listBankAccounts", "/bank-accounts", {
      params: WorkspaceParams,
      success: Schema.Array(BankAccountView),
      error: UnavailableHttpError,
    }).annotate(OpenApi.Summary, "List bank accounts"),
  )
  .add(
    HttpApiEndpoint.post("createBankAccount", "/bank-accounts", {
      params: WorkspaceParams,
      headers: IdempotencyHeaders,
      payload: BankAccountInput,
      success: Created(BankAccountView),
      error: [InvalidHttpError, NotFoundHttpError, ConflictHttpError, UnavailableHttpError],
    })
      .annotate(OpenApi.Summary, "Add a bank account")
      .annotate(Revisioned, true),
  )
  .add(
    HttpApiEndpoint.put("updateBankAccount", "/bank-accounts/:bankAccountId", {
      params: BankAccountParams,
      headers: IfMatchHeaders,
      payload: BankAccountInput,
      success: BankAccountView,
      error: [
        InvalidHttpError,
        NotFoundHttpError,
        ConflictHttpError,
        ...RevisionedEdgeErrors,
        UnavailableHttpError,
      ],
    })
      .annotate(OpenApi.Summary, "Update a bank account")
      .annotate(Revisioned, true),
  )
  .add(
    HttpApiEndpoint.delete("removeBankAccount", "/bank-accounts/:bankAccountId", {
      params: BankAccountParams,
      headers: IfMatchHeaders,
      query: { replacement: Schema.optional(BankAccountId) },
      success: NoContent,
      error: [
        ConflictHttpError,
        InvalidHttpError,
        NotFoundHttpError,
        ...RevisionedEdgeErrors,
        UnavailableHttpError,
      ],
    }).annotate(OpenApi.Summary, "Remove a bank account"),
  )
  .add(
    HttpApiEndpoint.get("listSeries", "/numbering-series", {
      params: WorkspaceParams,
      success: Schema.Array(NumberingSeriesView),
      error: UnavailableHttpError,
    }).annotate(OpenApi.Summary, "List numbering series"),
  )
  .add(
    HttpApiEndpoint.post("createSeries", "/numbering-series", {
      params: WorkspaceParams,
      headers: IdempotencyHeaders,
      payload: SeriesInput,
      success: Created(NumberingSeriesView),
      error: [InvalidHttpError, ConflictHttpError, NotFoundHttpError, UnavailableHttpError],
    }).annotate(OpenApi.Summary, "Create a numbering series"),
  )
  .add(
    HttpApiEndpoint.put("updateSeries", "/numbering-series/:seriesId", {
      params: SeriesParams,
      payload: SeriesInput,
      success: NumberingSeriesView,
      error: [InvalidHttpError, ConflictHttpError, NotFoundHttpError, UnavailableHttpError],
    }).annotate(OpenApi.Summary, "Update a numbering series"),
  )
  .add(
    HttpApiEndpoint.post("close", "/close", {
      params: WorkspaceParams,
      payload: CloseWorkspaceInput,
      success: NoContent,
      error: [InvalidHttpError, Unauthorized.schema, UnavailableHttpError], // fresh session required (rule A6)
    })
      .annotate(OpenApi.Summary, "Close the workspace")
      .middleware(FreshSession),
  )
  .prefix("/workspaces/:workspaceId")
  .middleware(WorkspaceMember)
  .middleware(EdgeGuard)
  .middleware(Authentication)
  .annotate(
    OpenApi.Description,
    "Issuing Entity, Tax Regime, defaults, bank accounts and Numbering Series",
  ) {}

const MemberParams = { ...WorkspaceParams, userId: UserId };
const InvitationParams = { ...WorkspaceParams, invitationId: InvitationId };

export class TeamGroup extends HttpApiGroup.make("team")
  .add(
    HttpApiEndpoint.get("listMembers", "/members", {
      params: WorkspaceParams,
      success: Schema.Array(MemberView),
      error: UnavailableHttpError,
    }).annotate(OpenApi.Summary, "List members"),
  )
  .add(
    HttpApiEndpoint.put("setRole", "/members/:userId/role", {
      params: MemberParams,
      payload: SetRoleInput,
      success: NoContent,
      error: [ConflictHttpError, NotFoundHttpError, UnavailableHttpError],
    }).annotate(OpenApi.Summary, "Change a member's role"),
  )
  .add(
    HttpApiEndpoint.delete("removeMember", "/members/:userId", {
      params: MemberParams,
      success: NoContent,
      error: [ConflictHttpError, NotFoundHttpError, UnavailableHttpError],
    }).annotate(OpenApi.Summary, "Remove a member"),
  )
  .add(
    HttpApiEndpoint.post("leave", "/members/me/leave", {
      params: WorkspaceParams,
      success: NoContent,
      error: [ConflictHttpError, UnavailableHttpError],
    }).annotate(OpenApi.Summary, "Leave the workspace"),
  )
  .add(
    HttpApiEndpoint.get("listInvitations", "/invitations", {
      params: WorkspaceParams,
      success: Schema.Array(InvitationView),
      error: UnavailableHttpError,
    }).annotate(OpenApi.Summary, "List pending invitations"),
  )
  .add(
    HttpApiEndpoint.post("invite", "/invitations", {
      params: WorkspaceParams,
      headers: IdempotencyHeaders,
      payload: InviteInput,
      success: Created(InvitationView),
      error: [InvalidHttpError, ConflictHttpError, UnavailableHttpError],
    }).annotate(OpenApi.Summary, "Invite a member"),
  )
  .add(
    HttpApiEndpoint.delete("revokeInvitation", "/invitations/:invitationId", {
      params: InvitationParams,
      success: NoContent,
      error: [NotFoundHttpError, UnavailableHttpError],
    }).annotate(OpenApi.Summary, "Revoke an invitation"),
  )
  .add(
    HttpApiEndpoint.post("resendInvitation", "/invitations/:invitationId/resend", {
      params: InvitationParams,
      success: AcceptedEmpty,
      error: [ConflictHttpError, NotFoundHttpError, UnavailableHttpError],
    }).annotate(OpenApi.Summary, "Resend an invitation"),
  )
  .add(
    HttpApiEndpoint.post("transferOwnership", "/ownership-transfer", {
      params: WorkspaceParams,
      headers: IdempotencyHeaders,
      payload: TransferOwnershipInput,
      success: NoContent,
      error: [ConflictHttpError, Unauthorized.schema, NotFoundHttpError, UnavailableHttpError], // Unauthorized: fresh session (A6)
    })
      .annotate(OpenApi.Summary, "Transfer workspace ownership")
      .middleware(FreshSession),
  )
  .prefix("/workspaces/:workspaceId")
  .middleware(WorkspaceMember)
  .middleware(EdgeGuard)
  .middleware(Authentication) {}

const ImageParams = { ...WorkspaceParams, image: BrandingImage };

export class BrandingGroup extends HttpApiGroup.make("branding")
  .add(
    HttpApiEndpoint.get("getBranding", "/", {
      params: WorkspaceParams,
      success: BrandingView,
      error: UnavailableHttpError,
    })
      .annotate(OpenApi.Summary, "Get branding")
      .annotate(Revisioned, true),
  )
  .add(
    HttpApiEndpoint.patch("updateBranding", "/", {
      params: WorkspaceParams,
      headers: IfMatchHeaders,
      payload: BrandingPatch,
      success: BrandingView,
      error: [InvalidHttpError, ConflictHttpError, ...RevisionedEdgeErrors, UnavailableHttpError],
    })
      .annotate(OpenApi.Summary, "Update branding")
      .annotate(Revisioned, true),
  )
  .add(
    HttpApiEndpoint.post("previewPdf", "/preview-pdf", {
      params: WorkspaceParams,
      payload: BrandingPreviewInput,
      success: PdfBytes,
      error: [InvalidHttpError, UnavailableHttpError, RateLimited.schema],
    }).annotate(OpenApi.Summary, "Preview branding as a PDF"),
  )
  .add(
    HttpApiEndpoint.put("putImage", "/:image", {
      params: ImageParams,
      payload: BrandingImagePayload,
      success: ImageRef,
      error: [InvalidHttpError, PayloadTooLarge.schema, UnavailableHttpError],
    }).annotate(OpenApi.Summary, "Upload a branding image"),
  )
  .add(
    HttpApiEndpoint.get("getImage", "/:image", {
      params: ImageParams,
      success: ImageBytes,
      error: [UnavailableHttpError, NotFoundHttpError],
    }).annotate(OpenApi.Summary, "Download a branding image"),
  )
  .add(
    HttpApiEndpoint.delete("removeImage", "/:image", {
      params: ImageParams,
      success: NoContent,
      error: UnavailableHttpError,
    }).annotate(OpenApi.Summary, "Remove a branding image"),
  )
  .prefix("/workspaces/:workspaceId/branding")
  .middleware(WorkspaceMember)
  .middleware(EdgeGuard)
  .middleware(Authentication) {}

export class ApiKeysGroup extends HttpApiGroup.make("apiKeys")
  .add(
    HttpApiEndpoint.get("listApiKeys", "/", {
      params: WorkspaceParams,
      success: Schema.Array(ApiKeyView),
    }).annotate(OpenApi.Summary, "List API keys"),
  )
  .add(
    // No Idempotency-Key: a replay would have to store the secret.
    HttpApiEndpoint.post("createApiKey", "/", {
      params: WorkspaceParams,
      payload: ApiKeyCreate,
      success: Created(ApiKeyCreated),
      error: InvalidHttpError,
    }).annotate(OpenApi.Summary, "Create an API key"),
  )
  .add(
    HttpApiEndpoint.delete("revokeApiKey", "/:keyId", {
      params: { ...WorkspaceParams, keyId: ApiKeyId },
      success: NoContent,
    }).annotate(OpenApi.Summary, "Revoke an API key"),
  )
  .prefix("/workspaces/:workspaceId/api-keys")
  .middleware(WorkspaceMember)
  .middleware(SessionOnly)
  .middleware(EdgeGuard)
  .middleware(Authentication) {}

export class ConnectedAppsGroup extends HttpApiGroup.make("connectedApps")
  .add(
    HttpApiEndpoint.get("listConnectedApps", "/", {
      params: WorkspaceParams,
      success: Schema.Array(ConnectedAppView),
    }).annotate(OpenApi.Summary, "List connected apps"),
  )
  .add(
    HttpApiEndpoint.delete("revokeConnectedApp", "/:grantId", {
      params: { ...WorkspaceParams, grantId: Schema.NonEmptyString },
      success: NoContent,
    }).annotate(OpenApi.Summary, "Revoke a connected app"),
  )
  .prefix("/workspaces/:workspaceId/connected-apps")
  .middleware(WorkspaceMember)
  .middleware(SessionOnly)
  .middleware(EdgeGuard)
  .middleware(Authentication) {}
