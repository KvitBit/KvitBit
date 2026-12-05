import type { OAuthProviderId } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import type { I18n } from "../../i18n/i18n-context";
import type { AuthMethodItem } from "./auth-methods";
import { OAuthProviderIcon } from "./oauth-provider-icon";

const PROVIDER_LABELS: Readonly<
  Record<OAuthProviderId, { readonly en: string; readonly cs: string; readonly short: string }>
> = {
  google: { en: "Continue with Google", cs: "Pokračovat přes Google", short: "Google" },
  github: { en: "Continue with GitHub", cs: "Pokračovat přes GitHub", short: "GitHub" },
  gitlab: { en: "Continue with GitLab", cs: "Pokračovat přes GitLab", short: "GitLab" },
  chatgpt: { en: "Continue with ChatGPT", cs: "Pokračovat přes ChatGPT", short: "ChatGPT" },
};

export function makeOAuthMethodItem({
  provider,
  size,
  local,
  busy,
  disabled,
  onSelect,
}: {
  readonly provider: OAuthProviderId;
  readonly size: "large" | "compact";
  readonly local: I18n["local"];
  readonly busy: boolean;
  readonly disabled?: boolean;
  readonly onSelect: (provider: OAuthProviderId) => void;
}): AuthMethodItem {
  return {
    id: provider,
    label: local(PROVIDER_LABELS[provider]),
    shortLabel: PROVIDER_LABELS[provider].short,
    size,
    icon: <OAuthProviderIcon provider={provider} size={18} />,
    disabled: disabled === true || busy,
    busy,
    testID: provider === "google" ? "google-sign-in" : `oauth-sign-in-${provider}`,
    onPress: () => onSelect(provider),
  };
}

export function partitionOAuthProviders(providers: ReadonlyArray<OAuthProviderId>): {
  readonly primary: OAuthProviderId | undefined;
  readonly rest: ReadonlyArray<OAuthProviderId>;
} {
  const primary = Arr.contains(providers, "google") ? "google" : providers[0];
  if (primary === undefined) return { primary: undefined, rest: providers };
  return {
    primary,
    rest: Arr.filter(providers, (provider) => provider !== primary),
  };
}
