/**
 * Settings for the remote MCP adapter (http-mcp-contracts section 6).
 * Reads shared settings from `ServerConfig`.
 */

import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Str from "effect/String";
import { ServerConfig } from "../config";
import { derivePdfDownloadKey } from "../wiring/secrets";

const DEFAULT_TEST_PDF_DOWNLOAD_KEY = new Uint8Array(32).fill(0x5a);

export interface McpConfigValues {
  /** Public origin, no trailing slash (APP_ORIGIN). */
  readonly appOrigin: string;
  /** Origins allowed in the `Origin` header on `/mcp` requests (empty/absent Origin is allowed). */
  readonly trustedOrigins: ReadonlySet<string>;
  /** Server version advertised in MCP `serverInfo`. */
  readonly version: string;
  /** 32-byte HMAC-SHA256 key for short-lived MCP PDF download URLs. */
  readonly pdfDownloadKey: Uint8Array;
}

export class McpConfig extends Context.Service<McpConfig, McpConfigValues>()(
  "@kvitbit/server/mcp/config/McpConfig",
) {}

const originList = (name: string) =>
  Config.String(name).pipe(
    Config.withDefault(""),
    Config.map((raw) =>
      Arr.map(
        Arr.filter(
          Arr.map(Str.split(raw, ","), (entry) => Str.trim(entry)),
          (entry) => entry.length > 0,
        ),
        (entry) => new URL(entry).origin,
      ),
    ),
  );

export const makeMcpConfig = (base: {
  readonly appOrigin: string;
  readonly trustedOrigins?: ReadonlyArray<string>;
  readonly version?: string;
  readonly pdfDownloadKey?: Uint8Array;
}): McpConfigValues => {
  const appOrigin = new URL(base.appOrigin).origin;
  return {
    appOrigin,
    trustedOrigins: new Set([appOrigin, ...(base.trustedOrigins ?? [])]),
    version: base.version ?? "0.0.0",
    pdfDownloadKey: base.pdfDownloadKey ?? DEFAULT_TEST_PDF_DOWNLOAD_KEY,
  };
};

/** `McpConfig` from the process environment (`ServerConfig` + optional MCP-relevant overrides). */
export const McpConfigLive: Layer.Layer<McpConfig, Config.ConfigError> = Layer.effect(
  McpConfig,
  Effect.gen(function* () {
    const server = yield* ServerConfig;
    const trustedOrigins = yield* originList("KVITBIT_TRUSTED_ORIGINS");
    const version = yield* Config.String("KVITBIT_VERSION").pipe(Config.withDefault("0.0.0"));
    const pdfDownloadKey = yield* server.authSecret.pipe(
      Redacted.value,
      derivePdfDownloadKey,
      Effect.orDie,
    );
    return makeMcpConfig({
      appOrigin: server.appOrigin,
      trustedOrigins,
      version,
      pdfDownloadKey,
    });
  }),
);

/** Fixed `McpConfig` for tests. */
export const McpConfigTest = (
  overrides: Partial<Parameters<typeof makeMcpConfig>[0]> = {},
): Layer.Layer<McpConfig> =>
  Layer.succeed(
    McpConfig,
    makeMcpConfig({
      appOrigin: "https://kvitbit.test",
      version: "0.0.0-test",
      ...overrides,
    }),
  );
