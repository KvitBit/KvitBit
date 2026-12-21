/**
 * Revokes a removed/departing member's credentials (API keys and MCP OAuth grants + Better Auth
 * tokens) in the transaction that changes the membership (http-mcp-contracts 2.1 A2, 3.5.3; ADR-0017).
 * Core's `MemberCredentialsRevoker` also runs inside `Workspaces.setRole(..., null)` / `leave`.
 */
import { transactionWithRetry } from "@kvitbit/adapters/sql";
import { Unavailable, type UserId, type WorkspaceId } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

export const changeMembershipAndRevokeCredentials = Effect.fnUntraced(function* <E, R>(
  sql: SqlClient.SqlClient,
  change: Effect.Effect<void, E, R>,
  workspaceId: WorkspaceId,
  userId: UserId,
) {
  const revoke = Effect.gen(function* () {
    yield* change;
    yield* sql`DELETE FROM workspace_api_keys WHERE workspace_id = ${workspaceId} AND created_by = ${userId}`;
    yield* sql`DELETE FROM auth.apikey WHERE workspace_id = ${workspaceId} AND created_by = ${userId}`;
    const grants = yield* sql<{ id: string }>`
      SELECT id FROM mcp_workspace_grants
      WHERE workspace_id = ${workspaceId} AND user_id = ${userId}
    `;
    for (const grant of grants) {
      yield* sql`DELETE FROM auth.oauth_access_token WHERE reference_id = ${grant.id} OR consent_id = ${grant.id}`;
      yield* sql`DELETE FROM auth.oauth_refresh_token WHERE reference_id = ${grant.id} OR consent_id = ${grant.id}`;
      yield* sql`DELETE FROM auth.oauth_consent WHERE id = ${grant.id}`;
    }
    yield* sql`DELETE FROM mcp_workspace_grants WHERE workspace_id = ${workspaceId} AND user_id = ${userId}`;
    yield* sql`DELETE FROM auth.oauth_consent WHERE workspace_id = ${workspaceId} AND user_id = ${userId}`;
  });
  const current = yield* Effect.serviceOption(sql.transactionService);
  // MCP already owns the transaction that claims the approval and records the result.
  const transaction = Option.isSome(current) ? revoke : transactionWithRetry(revoke);
  return yield* transaction.pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.mapError((error) =>
      SqlError.isSqlError(error) ? Unavailable.make({ dependency: "database" }) : error,
    ),
  );
});
