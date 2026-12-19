import { BRANDING_IMAGE_MAX_BYTES, BrandingPreviewInput, SeriesInput } from "@kvitbit/api-contract";
import {
  BankAccountId,
  BankAccountInput,
  BankAccountView,
  BrandingImage,
  BrandingPatch,
  InvitationId,
  InvitationRole,
  IssuingEntityPatch,
  NumberingSeriesId,
  UserId,
  WorkspaceSettingsPatch,
  type Workspaces,
} from "@kvitbit/domain/contract";
import { resolveTheme } from "@kvitbit/theme";
import * as Arr from "effect/Array";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { downloadResponse, requestWasReplayed } from "../http/conventions";
import { toBrandingView } from "../http/groups/branding";
import { streamSingleFile } from "../http/groups/records/multipart";
import { changeMembershipAndRevokeCredentials } from "../http/groups/workspace/revokeCredentials";
import type { Analytics } from "../runtime/analytics";
import {
  type DownloadOpEntry,
  decodeParams,
  decodePayload,
  decodeQuery,
  downloadOp,
  type JsonOpEntry,
  jsonOp,
  type UploadOpEntry,
  uploadOp,
  WorkspaceParams,
  withRevisionValue,
} from "./runtime";

const WorkspaceIdParams = Schema.Struct(WorkspaceParams);
const BankAccountParams = Schema.Struct({ ...WorkspaceParams, bankAccountId: BankAccountId });
const RemoveBankAccountQuery = Schema.Struct({ replacement: Schema.optional(BankAccountId) });
const SeriesParams = Schema.Struct({ ...WorkspaceParams, seriesId: NumberingSeriesId });
const MemberParams = Schema.Struct({ ...WorkspaceParams, userId: UserId });
const InvitationParams = Schema.Struct({ ...WorkspaceParams, invitationId: InvitationId });
const BrandingImageParams = Schema.Struct({ ...WorkspaceParams, image: BrandingImage });
const SetRolePayload = Schema.Struct({ role: InvitationRole });
const InvitePayload = Schema.Struct({ email: Schema.NonEmptyString, role: InvitationRole });

export interface WorkspaceOpsDeps {
  readonly workspaces: Workspaces["Service"];
  readonly sql: SqlClient.SqlClient;
  readonly analytics: Analytics["Service"];
  readonly digest: Digest.Digest["Service"];
}

export const buildWorkspaceJsonOps = (deps: WorkspaceOpsDeps): ReadonlyArray<JsonOpEntry> => [
  ...workspaceCoreOps(deps.workspaces),
  ...teamOps(deps),
  ...brandingOps(deps),
];

function bankAccountWithId(
  payload: BankAccountInput,
  id: BankAccountId,
  expectedRevision: number,
): BankAccountInput & { readonly id: BankAccountId; readonly expectedRevision: number } {
  const fields = Predicate.isObject(payload) ? payload : {};
  return { ...BankAccountInput.make(fields), id, expectedRevision };
}

function workspaceCoreOps(workspaces: Workspaces["Service"]): ReadonlyArray<JsonOpEntry> {
  return [
    jsonOp({
      id: "workspace.updateIssuingEntity",
      run: Effect.fnUntraced(function* ({ caller, payload, expectedRevision }) {
        const decoded = yield* decodePayload({ schema: IssuingEntityPatch, payload });
        return yield* withRevisionValue(expectedRevision, (rev) =>
          workspaces.updateIssuingEntity(caller, decoded, rev),
        );
      }),
    }),
    jsonOp({
      id: "workspace.updateSettings",
      run: Effect.fnUntraced(function* ({ caller, payload, expectedRevision }) {
        const decoded = yield* decodePayload({ schema: WorkspaceSettingsPatch, payload });
        return yield* withRevisionValue(expectedRevision, (rev) =>
          workspaces.updateSettings(caller, decoded, rev),
        );
      }),
    }),
    jsonOp({
      id: "workspace.listBankAccounts",
      run: ({ caller }) =>
        Effect.map(workspaces.current(caller), (view) =>
          Arr.isArray(view["bankAccounts"])
            ? Arr.map(view["bankAccounts"], (account) => BankAccountView.make(account))
            : [],
        ),
    }),
    jsonOp({
      id: "workspace.createBankAccount",
      run: Effect.fnUntraced(function* ({ caller, payload, requestOptions }) {
        const decoded = yield* decodePayload({ schema: BankAccountInput, payload });
        return yield* workspaces.saveBankAccount(caller, decoded, requestOptions);
      }),
    }),
    jsonOp({
      id: "workspace.updateBankAccount",
      run: Effect.fnUntraced(function* ({ caller, params, payload, expectedRevision }) {
        const { bankAccountId } = yield* decodeParams({ schema: BankAccountParams, params });
        const decoded = yield* decodePayload({ schema: BankAccountInput, payload });
        return yield* withRevisionValue(expectedRevision, (rev) =>
          workspaces.saveBankAccount(caller, bankAccountWithId(decoded, bankAccountId, rev)),
        );
      }),
    }),
    jsonOp({
      id: "workspace.removeBankAccount",
      run: Effect.fnUntraced(function* ({ caller, params, query, expectedRevision }) {
        const { bankAccountId } = yield* decodeParams({ schema: BankAccountParams, params });
        const decodedQuery = yield* decodeQuery({ schema: RemoveBankAccountQuery, query });
        return yield* withRevisionValue(expectedRevision, (rev) =>
          workspaces.removeBankAccount(caller, bankAccountId, decodedQuery.replacement, rev),
        );
      }),
    }),
    jsonOp({
      id: "workspace.createSeries",
      run: Effect.fnUntraced(function* ({ caller, payload, requestOptions }) {
        const decoded = yield* decodePayload({ schema: SeriesInput, payload });
        return yield* workspaces.configureSeries(caller, decoded, requestOptions);
      }),
    }),
    jsonOp({
      id: "workspace.updateSeries",
      run: Effect.fnUntraced(function* ({ caller, params, payload }) {
        const { seriesId } = yield* decodeParams({ schema: SeriesParams, params });
        const decoded = yield* decodePayload({ schema: SeriesInput, payload });
        return yield* workspaces.configureSeries(caller, { ...decoded, id: seriesId });
      }),
    }),
  ];
}

function teamOps({
  workspaces,
  sql,
  analytics,
}: Pick<WorkspaceOpsDeps, "workspaces" | "sql" | "analytics">): ReadonlyArray<JsonOpEntry> {
  return [
    jsonOp({ id: "team.listMembers", run: ({ caller }) => workspaces.members(caller) }),
    jsonOp({
      id: "team.setRole",
      run: Effect.fnUntraced(function* ({ caller, params, payload }) {
        const { userId } = yield* decodeParams({ schema: MemberParams, params });
        const decoded = yield* decodePayload({ schema: SetRolePayload, payload });
        return yield* workspaces.setRole(caller, userId, decoded.role);
      }),
    }),
    jsonOp({
      id: "team.removeMember",
      run: Effect.fnUntraced(function* ({ caller, params }) {
        const { workspaceId, userId } = yield* decodeParams({ schema: MemberParams, params });
        return yield* changeMembershipAndRevokeCredentials(
          sql,
          workspaces.setRole(caller, userId, null),
          workspaceId,
          userId,
        );
      }),
    }),
    jsonOp({
      id: "team.leave",
      run: Effect.fnUntraced(function* ({ caller, principal, params }) {
        const { workspaceId } = yield* decodeParams({ schema: WorkspaceIdParams, params });
        return yield* changeMembershipAndRevokeCredentials(
          sql,
          workspaces.leave(caller),
          workspaceId,
          principal.userId,
        );
      }),
    }),
    jsonOp({ id: "team.listInvitations", run: ({ caller }) => workspaces.invitations(caller) }),
    jsonOp({
      id: "team.invite",
      run: Effect.fnUntraced(function* ({ caller, params, payload, requestOptions }) {
        const { workspaceId } = yield* decodeParams({ schema: WorkspaceIdParams, params });
        const decoded = yield* decodePayload({ schema: InvitePayload, payload });
        const view = yield* workspaces.invite(caller, decoded.email, decoded.role, requestOptions);
        if (!(yield* requestWasReplayed)) {
          yield* analytics.capture({
            event: "team_invitation_sent",
            userId: caller.userId,
            workspaceId,
            role: view.role,
          });
        }
        return view;
      }),
    }),
    jsonOp({
      id: "team.revokeInvitation",
      run: Effect.fnUntraced(function* ({ caller, params }) {
        const { invitationId } = yield* decodeParams({ schema: InvitationParams, params });
        return yield* workspaces.revokeInvitation(caller, invitationId);
      }),
    }),
    jsonOp({
      id: "team.resendInvitation",
      run: Effect.fnUntraced(function* ({ caller, params }) {
        const { invitationId } = yield* decodeParams({ schema: InvitationParams, params });
        return yield* workspaces.resendInvitation(caller, invitationId);
      }),
    }),
  ];
}

function brandingOps({
  workspaces,
  digest,
}: Pick<WorkspaceOpsDeps, "workspaces" | "digest">): ReadonlyArray<JsonOpEntry> {
  return [
    jsonOp({
      id: "branding.getBranding",
      run: ({ caller }) =>
        Effect.flatMap(workspaces.current(caller), (view) =>
          toBrandingView(view).pipe(Effect.provideService(Digest.Digest, digest)),
        ),
    }),
    jsonOp({
      id: "branding.updateBranding",
      run: Effect.fnUntraced(function* ({ caller, payload, expectedRevision }) {
        const decoded = yield* decodePayload({ schema: BrandingPatch, payload });
        return yield* withRevisionValue(
          expectedRevision,
          Effect.fnUntraced(function* (rev) {
            let preResolved: Effect.Success<ReturnType<typeof resolveTheme>> | null | undefined;
            if (decoded.theme === null) {
              preResolved = null;
            } else if (decoded.theme !== undefined) {
              preResolved = yield* resolveTheme(decoded.theme).pipe(
                Effect.provideService(Digest.Digest, digest),
              );
            }
            const view = yield* workspaces.updateSettings(caller, { branding: decoded }, rev);
            return yield* toBrandingView(view, preResolved).pipe(
              Effect.provideService(Digest.Digest, digest),
            );
          }),
        );
      }),
    }),
    jsonOp({
      id: "branding.removeImage",
      run: Effect.fnUntraced(function* ({ caller, params }) {
        const { image } = yield* decodeParams({ schema: BrandingImageParams, params });
        return yield* workspaces.removeBrandingImage(caller, image);
      }),
    }),
  ];
}

export const buildWorkspaceDownloadOps = ({
  workspaces,
}: Pick<WorkspaceOpsDeps, "workspaces">): ReadonlyArray<DownloadOpEntry> => [
  downloadOp({
    id: "branding.previewPdf",
    run: Effect.fnUntraced(function* ({ caller, payload }) {
      const decoded = yield* decodePayload({ schema: BrandingPreviewInput, payload });
      const file = yield* workspaces.previewBranding(caller, decoded);
      return downloadResponse({ disposition: "inline" })(file);
    }),
  }),
  downloadOp({
    id: "branding.getImage",
    run: Effect.fnUntraced(function* ({ caller, params }) {
      const { image } = yield* decodeParams({ schema: BrandingImageParams, params });
      const file = yield* workspaces.brandingImage(caller, image);
      return downloadResponse({
        etag: file.sha256 === undefined ? undefined : `"${file.sha256}"`,
        cacheControl: "private, max-age=300",
      })(file);
    }),
  }),
];

export const buildWorkspaceUploadOps = ({
  workspaces,
}: Pick<WorkspaceOpsDeps, "workspaces">): ReadonlyArray<UploadOpEntry> => [
  uploadOp({
    id: "branding.putImage",
    status: 200,
    run: Effect.fnUntraced(function* ({ caller, params, parts }) {
      const { image } = yield* decodeParams({ schema: BrandingImageParams, params });
      return yield* streamSingleFile(parts, BRANDING_IMAGE_MAX_BYTES, (file) =>
        workspaces.setBrandingImage(caller, image, {
          contentType: file.contentType,
          bytes: file.bytes,
        }),
      );
    }),
  }),
];
