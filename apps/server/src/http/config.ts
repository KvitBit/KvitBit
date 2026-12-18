/**
 * Settings of the HTTP edge (http-mcp-contracts section 1). The shared process settings come
 * from `ServerConfig`; the variables below are read only by this stream.
 */

import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Str from "effect/String";
import { PostHogConfig, type PostHogSettings, ServerConfig } from "../config";
import {
  loadBotProtectionConfig,
  loadChatGptOAuth,
  loadEdgeConfig,
  loadGitHubOAuth,
  loadGitLabOAuth,
  loadGoogleOAuth,
  type ResolvedEdgeConfig,
} from "../config-contract";
import { type FeedbackConfig, makeFeedbackConfig } from "./feedback/access";

export interface HttpConfigValues {
  /** Public origin, no trailing slash (APP_ORIGIN). */
  readonly appOrigin: string;
  /**
   * Origins trusted for cookie writes (rule A5): the app origin plus KVITBIT_TRUSTED_ORIGINS.
   */
  readonly trustedOrigins: ReadonlySet<string>;
  /** Extra origins allowed to call `/api/v1` cross-origin (KVITBIT_CORS_ORIGINS); none by default. */
  readonly corsOrigins: ReadonlyArray<string>;
  /** Reverse-proxy hops whose `X-Forwarded-For` entries are trusted (KVITBIT_TRUSTED_PROXY_HOPS). */
  readonly trustedProxyHops: number;
  readonly edge: ResolvedEdgeConfig;
  readonly webDir: Option.Option<string>;
  readonly pwaDir: Option.Option<string>;
  /** Reported by `GET /api/v1/config` (KVITBIT_VERSION). */
  readonly version: string;
  /** `GET /api/v1/config` `features.signUp` (KVITBIT_SIGN_UP, default true). */
  readonly signUp: boolean;
  readonly googleOAuth?: Effect.Success<typeof loadGoogleOAuth>;
  readonly githubOAuth?: Effect.Success<typeof loadGitHubOAuth>;
  readonly gitlabOAuth?: Effect.Success<typeof loadGitLabOAuth>;
  readonly chatgptOAuth?: Effect.Success<typeof loadChatGptOAuth>;
  /** `GET /api/v1/config` `botProtection` (`"altcha"` when ALTCHA_HMAC_KEY is set, else `"none"`). */
  readonly botProtection: "altcha" | "none";
  /** Keys the daily `VisitorHash` of share-link visitors (derived from BETTER_AUTH_SECRET). */
  readonly visitorSecret: Redacted.Redacted<string>;
  readonly posthog: PostHogSettings | null;
  readonly feedback?: FeedbackConfig | undefined;
  readonly bankMailWebhookSecret?: Redacted.Redacted<string> | undefined;
}

export class HttpConfig extends Context.Service<HttpConfig, HttpConfigValues>()(
  "@kvitbit/server/http/config/HttpConfig",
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

export const makeHttpConfig = (
  base: Pick<
    HttpConfigValues,
    "appOrigin" | "trustedProxyHops" | "webDir" | "pwaDir" | "visitorSecret"
  > &
    Partial<
      Pick<
        HttpConfigValues,
        | "edge"
        | "corsOrigins"
        | "version"
        | "signUp"
        | "botProtection"
        | "feedback"
        | "bankMailWebhookSecret"
        | "posthog"
        | "googleOAuth"
        | "githubOAuth"
        | "gitlabOAuth"
        | "chatgptOAuth"
      >
    > & {
      readonly trustedOrigins?: ReadonlyArray<string>;
    },
): HttpConfigValues => {
  const appOrigin = new URL(base.appOrigin).origin;
  return {
    appOrigin,
    trustedOrigins: new Set([appOrigin, ...(base.trustedOrigins ?? [])]),
    corsOrigins: base.corsOrigins ?? [],
    trustedProxyHops: base.trustedProxyHops,
    edge: base.edge ?? { provider: "gcp" },
    webDir: base.webDir,
    pwaDir: base.pwaDir,
    version: base.version ?? "0.0.0",
    signUp: base.signUp ?? true,
    googleOAuth: base.googleOAuth,
    githubOAuth: base.githubOAuth,
    gitlabOAuth: base.gitlabOAuth,
    chatgptOAuth: base.chatgptOAuth,
    botProtection: base.botProtection ?? "none",
    visitorSecret: base.visitorSecret,
    posthog: base.posthog ?? null,
    feedback: base.feedback,
    bankMailWebhookSecret: base.bankMailWebhookSecret,
  };
};

/** HttpConfig from the environment. */
export const HttpConfigLive: Layer.Layer<HttpConfig, Config.ConfigError> = Layer.effect(
  HttpConfig,
  Effect.gen(function* () {
    const server = yield* ServerConfig;
    const trustedOrigins = yield* originList("KVITBIT_TRUSTED_ORIGINS");
    const corsOrigins = yield* originList("KVITBIT_CORS_ORIGINS");
    const version = yield* Config.String("KVITBIT_VERSION").pipe(Config.withDefault("0.0.0"));
    const signUp = yield* Config.Boolean("KVITBIT_SIGN_UP").pipe(Config.withDefault(true));
    const botProtection = yield* loadBotProtectionConfig;
    const edge = yield* loadEdgeConfig;
    const posthog = yield* PostHogConfig;
    const googleOAuth = yield* loadGoogleOAuth;
    const githubOAuth = yield* loadGitHubOAuth;
    const gitlabOAuth = yield* loadGitLabOAuth;
    const chatgptOAuth = yield* loadChatGptOAuth;
    const feedbackToken = yield* Config.option(Config.Redacted("KVITBIT_FEEDBACK_GITHUB_TOKEN"));
    const feedbackRepo = yield* Config.String("KVITBIT_FEEDBACK_GITHUB_REPO").pipe(
      Config.withDefault(""),
    );
    const feedbackOwners = yield* Config.String("KVITBIT_FEEDBACK_OWNER_EMAILS").pipe(
      Config.withDefault(""),
    );
    const bankMailSecretOpt = yield* Config.option(
      Config.Redacted("KVITBIT_BANK_MAIL_WEBHOOK_SECRET"),
    );
    const bankMailWebhookSecret = bankMailSecretOpt.pipe(
      Option.filter((s) => s.pipe(Redacted.value, Str.trim).length > 0),
      Option.getOrUndefined,
    );
    return makeHttpConfig({
      appOrigin: server.appOrigin,
      trustedProxyHops: server.trustedProxyHops,
      edge,
      webDir: server.webDir,
      pwaDir: server.pwaDir,
      visitorSecret: server.authSecret,
      trustedOrigins,
      corsOrigins,
      version,
      signUp,
      googleOAuth,
      githubOAuth,
      gitlabOAuth,
      chatgptOAuth,
      botProtection: botProtection.mode,
      posthog,
      feedback: makeFeedbackConfig(
        Option.getOrUndefined(feedbackToken),
        feedbackRepo,
        feedbackOwners,
      ),
      bankMailWebhookSecret,
    });
  }),
);

/** For tests: a fixed configuration. */
export const HttpConfigTest = (overrides: Partial<Parameters<typeof makeHttpConfig>[0]> = {}) =>
  Layer.succeed(
    HttpConfig,
    makeHttpConfig({
      appOrigin: "https://kvitbit.test",
      trustedProxyHops: 1,
      webDir: Option.none(),
      pwaDir: Option.none(),
      visitorSecret: Redacted.make("test-visitor-secret"),
      ...overrides,
    }),
  );
