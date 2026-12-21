/** Helpers shared by the group definitions. */
import { WorkspaceId } from "@kvitbit/domain/contract";
import {
  ConflictHttpError,
  ForbiddenHttpError,
  InvalidHttpError,
  NotFoundHttpError,
  UnavailableHttpError,
} from "../error-envelope";

/**
 * Every Workspace endpoint declares `workspaceId` itself: the group prefix carries
 * `:workspaceId`, and HttpApiClient fills path segments only from the endpoint's `params`.
 */
export const WorkspaceParams = { workspaceId: WorkspaceId };

/** The five core errors, for endpoints whose tables say "core errors". */
export const CoreErrors = [
  NotFoundHttpError,
  ForbiddenHttpError,
  InvalidHttpError,
  ConflictHttpError,
  UnavailableHttpError,
] as const;
