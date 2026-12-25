/**
 * The Workspace's optional Tax Profile (DPFDP7 family, deductions, advances and filing
 * defaults). A singleton at revision 0 until the first save; `workspace.settings` for the full profile.
 */

import { TaxFilingDefaults, TaxProfile, TaxProfileView } from "@kvitbit/domain/contract";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as OpenApi from "effect/http-api/OpenApi";
import { RevisionedEdgeErrors } from "../edge-errors";
import { ConflictHttpError, InvalidHttpError, UnavailableHttpError } from "../error-envelope";
import { IfMatchHeaders, Revisioned } from "../http";
import { Authentication, EdgeGuard, WorkspaceMember } from "../security";
import { WorkspaceParams } from "./shared";

export class TaxProfileGroup extends HttpApiGroup.make("taxProfile")
  .add(
    HttpApiEndpoint.get("defaults", "/tax-profile/defaults", {
      params: WorkspaceParams,
      success: TaxFilingDefaults,
      error: [UnavailableHttpError],
    }).annotate(OpenApi.Summary, "Get workspace tax export defaults"),
  )
  .add(
    HttpApiEndpoint.get("get", "/tax-profile", {
      params: WorkspaceParams,
      success: TaxProfileView,
      error: [UnavailableHttpError],
    })
      .annotate(OpenApi.Summary, "Get the tax profile")
      .annotate(Revisioned, true),
  )
  // If-Match: 0 creates the profile.
  .add(
    HttpApiEndpoint.put("save", "/tax-profile", {
      params: WorkspaceParams,
      headers: IfMatchHeaders,
      payload: TaxProfile,
      success: TaxProfileView,
      error: [InvalidHttpError, ConflictHttpError, ...RevisionedEdgeErrors, UnavailableHttpError],
    })
      .annotate(OpenApi.Summary, "Save the tax profile")
      .annotate(Revisioned, true),
  )
  .prefix("/workspaces/:workspaceId")
  .middleware(WorkspaceMember)
  .middleware(EdgeGuard)
  .middleware(Authentication) {}
