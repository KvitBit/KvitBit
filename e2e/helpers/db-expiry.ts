import { createHash } from "node:crypto";
import pg from "pg";

/**
 * Backdates one-time-link expiry on the disposable Neon preview database, for expired-link
 * tests only. Every UPDATE is keyed to a single token and must hit exactly one row.
 *
 * Sign-up verification (flow 1.2) is not covered: Better Auth 1.7.27 sends it as a stateless
 * HS256 JWT with no `auth.verification` row, so no DB write can expire it.
 */

export const DATABASE_URL_ENV = "KVITBIT_E2E_DATABASE_URL";

/** Runs one parameterised statement and returns the number of rows it updated. */
export type QueryRunner = (sql: string, params: ReadonlyArray<string>) => Promise<number>;

export interface ExpiryOptions {
  /** Defaults to `KVITBIT_E2E_DATABASE_URL`. Ignored when `run` is given. */
  readonly databaseUrl?: string;
  /** Replaces the `pg` connection, for tests. */
  readonly run?: QueryRunner;
}

const BACKDATE_VERIFICATION =
  "UPDATE auth.verification SET expires_at = now() - interval '1 hour' WHERE identifier = $1";

const BACKDATE_INVITATION =
  "UPDATE public.invitations SET expires_at = now() - interval '1 hour' WHERE token_hash = $1 AND status = 'pending'";

/** Neon appends `channel_binding=require`, which `pg` cannot satisfy over its TLS client. */
export const normalizeDatabaseUrl = (rawUrl: string): string => {
  const url = new URL(rawUrl);
  url.searchParams.delete("channel_binding");
  return url.toString();
};

/** Lowercase hex SHA-256 of the UTF-8 token, matching `sha256Hex` in `packages/core/src/shared/hash.ts`. */
export const invitationTokenHash = (token: string): string =>
  createHash("sha256").update(token, "utf8").digest("hex");

const resolveDatabaseUrl = (explicit: string | undefined): string => {
  const url = (explicit ?? process.env[DATABASE_URL_ENV])?.trim();
  if (url === undefined || url === "") {
    throw new Error(
      `${DATABASE_URL_ENV} is not set; refusing to backdate expiry without an explicit disposable database`,
    );
  }
  return url;
};

const pgRunner =
  (databaseUrl: string): QueryRunner =>
  async (sql, params) => {
    const client = new pg.Client({ connectionString: normalizeDatabaseUrl(databaseUrl) });
    await client.connect();
    try {
      const result = await client.query(sql, [...params]);
      return result.rowCount ?? 0;
    } finally {
      await client.end();
    }
  };

const backdate = async (
  what: string,
  sql: string,
  token: string,
  toKey: (token: string) => string,
  options: ExpiryOptions,
): Promise<void> => {
  if (token === "") {
    throw new Error(`Cannot expire ${what}: the token is empty`);
  }
  const run = options.run ?? pgRunner(resolveDatabaseUrl(options.databaseUrl));
  const updated = await run(sql, [toKey(token)]);
  if (updated !== 1) {
    throw new Error(
      `Expected to expire exactly 1 ${what} row but updated ${updated}; the token does not match a live row`,
    );
  }
};

/** Flow 1.4: expires the magic link whose emailed `token` query value is given. */
export const expireMagicLink = (token: string, options: ExpiryOptions = {}): Promise<void> =>
  backdate("magic link", BACKDATE_VERIFICATION, token, (value) => `magic-link:${value}`, options);

/** Flow 1.6: expires the password-reset link whose emailed `token` query value is given. */
export const expirePasswordReset = (token: string, options: ExpiryOptions = {}): Promise<void> =>
  backdate(
    "password reset",
    BACKDATE_VERIFICATION,
    token,
    (value) => `reset-password:${value}`,
    options,
  );

/** Flow 2.5: expires the pending workspace invitation whose emailed token is given. */
export const expireWorkspaceInvitation = (
  token: string,
  options: ExpiryOptions = {},
): Promise<void> =>
  backdate("workspace invitation", BACKDATE_INVITATION, token, invitationTokenHash, options);
