/** `config` group handler (http-mcp-contracts 3.5.1): public install configuration. */
import {
  Api,
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_TYPES,
  BRANDING_IMAGE_MAX_BYTES,
  BRANDING_IMAGE_TYPES,
  MOBILE_COMPATIBILITY_FLOOR,
  type OAuthProviderId,
  THEME_JSON_MAX_BYTES,
} from "@kvitbit/api-contract";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { POSTHOG_PROXY_PATH } from "../analyticsProxy";
import { HttpConfig, type HttpConfigValues } from "../config";

const enabledOAuthProviders = (config: HttpConfigValues): ReadonlyArray<OAuthProviderId> => {
  const providers: Array<OAuthProviderId> = [];
  if (config.googleOAuth !== undefined) providers.push("google");
  if (config.githubOAuth !== undefined) providers.push("github");
  if (config.gitlabOAuth !== undefined) providers.push("gitlab");
  if (config.chatgptOAuth !== undefined) providers.push("chatgpt");
  return providers;
};

export const ConfigGroupLive = HttpApiBuilder.group(
  Api,
  "config",
  Effect.fnUntraced(function* (handlers) {
    const config = yield* HttpConfig;
    return handlers.handle("getConfig", () =>
      Effect.succeed({
        version: config.version,
        googleSignInEnabled: config.googleOAuth !== undefined,
        oauthProviders: enabledOAuthProviders(config),
        botProtection: config.botProtection,
        mobile: MOBILE_COMPATIBILITY_FLOOR,
        analytics: {
          posthog:
            config.posthog === null
              ? null
              : { apiKey: config.posthog.apiKey, host: POSTHOG_PROXY_PATH },
        },
        uploads: {
          attachment: {
            maxBytes: ATTACHMENT_MAX_BYTES,
            types: [...ATTACHMENT_TYPES],
          },
          brandingImage: {
            maxBytes: BRANDING_IMAGE_MAX_BYTES,
            types: [...BRANDING_IMAGE_TYPES],
          },
          themeJson: {
            maxBytes: THEME_JSON_MAX_BYTES,
          },
        },
        features: {
          signUp: config.signUp,
          mcp: true,
          apiKeys: true,
        },
      }),
    );
  }),
);
