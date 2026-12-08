import type { WorkspaceId } from "@kvitbit/domain/contract";
import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";

/**
 * Workspace binding. Every Workspace endpoint takes `workspaceId` as a path parameter (the contract
 * declares no Workspace header); API calls always use the id, never the slug.
 */
interface WorkspaceParams {
  readonly workspaceId: WorkspaceId;
}

function workspaceParams(workspaceId: WorkspaceId): WorkspaceParams;
function workspaceParams<P extends object>(
  workspaceId: WorkspaceId,
  params: P,
): P & WorkspaceParams;
function workspaceParams<P extends object>(
  workspaceId: WorkspaceId,
  params: P | undefined,
): Partial<P> & WorkspaceParams;
function workspaceParams<P extends object>(
  workspaceId: WorkspaceId,
  params?: P,
): Partial<P> & WorkspaceParams {
  const extra: Partial<P> = params ?? {};
  return { ...extra, workspaceId };
}

export const inWorkspace: {
  (params?: undefined): (workspaceId: WorkspaceId) => WorkspaceParams;
  (workspaceId: WorkspaceId, params?: undefined): WorkspaceParams;
  <P extends object>(params: P): (workspaceId: WorkspaceId) => P & WorkspaceParams;
  <P extends object>(workspaceId: WorkspaceId, params: P): P & WorkspaceParams;
  <P extends object>(
    params: P | undefined,
  ): (workspaceId: WorkspaceId) => Partial<P> & WorkspaceParams;
  <P extends object>(workspaceId: WorkspaceId, params: P | undefined): Partial<P> & WorkspaceParams;
} = Fn.dual((args) => Predicate.isString(args[0]), workspaceParams);
