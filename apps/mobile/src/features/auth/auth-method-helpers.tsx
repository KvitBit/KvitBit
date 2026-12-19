import type { OAuthProviderId } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import KeyRound from "lucide-react-native/icons/key-round";
import Lock from "lucide-react-native/icons/lock";
import type { I18n } from "../../i18n/i18n-context";
import { Icon } from "../../ui";
import type { AuthMethodItem } from "./auth-methods";
import { OAuthProviderIcon } from "./oauth-provider-icon";

export type SignupMethod = "password" | "passkey";

const PROVIDER_LABELS = {
  google: {
    labelKey: "mobile.auth.continueWithGoogle",
    short: "Google",
  },
  github: {
    labelKey: "mobile.auth.continueWithGitHub",
    short: "GitHub",
  },
  gitlab: {
    labelKey: "mobile.auth.continueWithGitLab",
    short: "GitLab",
  },
  chatgpt: {
    labelKey: "mobile.auth.continueWithChatGPT",
    short: "ChatGPT",
  },
} as const satisfies Readonly<
  Record<OAuthProviderId, { readonly labelKey: string; readonly short: string }>
>;

export function buildSignUpMethods({
  t,
  method,
  invited,
  busy,
  oauthDisabled,
  providers,
  onSelectOAuth,
  onChangeMethod,
}: {
  readonly t: I18n["t"];
  readonly method: SignupMethod;
  readonly invited: boolean;
  readonly busy: boolean;
  readonly oauthDisabled: boolean;
  readonly providers: ReadonlyArray<OAuthProviderId>;
  readonly onSelectOAuth: (provider: OAuthProviderId) => void;
  readonly onChangeMethod: (method: SignupMethod) => void;
}): ReadonlyArray<AuthMethodItem> {
  const oauthItem = (provider: OAuthProviderId, size: "large" | "compact"): AuthMethodItem =>
    makeOAuthMethodItem({
      provider,
      size,
      t,
      busy,
      disabled: oauthDisabled,
      onSelect: onSelectOAuth,
    });
  const toggle = invited ? null : makeSignUpMethodToggle({ t, method, busy, onChangeMethod });

  if (providers.length + (toggle === null ? 0 : 1) <= 3) {
    const oauthItems = Arr.map(providers, (p) => oauthItem(p, "large"));
    return toggle === null ? oauthItems : [toggle, ...oauthItems];
  }

  const { primary, rest } = partitionOAuthProviders(providers);
  const leading = primary === undefined ? [] : [oauthItem(primary, "large")];
  if (toggle !== null) {
    return [...leading, toggle, ...Arr.map(rest, (p) => oauthItem(p, "compact"))];
  }
  const [second, ...remaining] = rest;
  const secondItem = second === undefined ? [] : [oauthItem(second, "large")];
  return [...leading, ...secondItem, ...Arr.map(remaining, (p) => oauthItem(p, "compact"))];
}

export function makeOAuthMethodItem({
  provider,
  size,
  t,
  busy,
  disabled,
  onSelect,
}: {
  readonly provider: OAuthProviderId;
  readonly size: "large" | "compact";
  readonly t: I18n["t"];
  readonly busy: boolean;
  readonly disabled?: boolean;
  readonly onSelect: (provider: OAuthProviderId) => void;
}): AuthMethodItem {
  return {
    id: provider,
    label: t(PROVIDER_LABELS[provider].labelKey),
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

function makeSignUpMethodToggle({
  t,
  method,
  busy,
  onChangeMethod,
}: {
  readonly t: I18n["t"];
  readonly method: SignupMethod;
  readonly busy: boolean;
  readonly onChangeMethod: (method: SignupMethod) => void;
}): AuthMethodItem {
  if (method === "passkey") {
    return {
      id: "password",
      label: t("auth.signIn.methodPassword"),
      size: "large",
      icon: <Icon icon={Lock} size={18} color="onSurface" />,
      disabled: busy,
      testID: "sign-up-method-password",
      onPress: () => onChangeMethod("password"),
    };
  }
  return {
    id: "passkey",
    label: t("auth.signIn.methodPasskey"),
    size: "large",
    icon: <Icon icon={KeyRound} size={18} color="onSurface" />,
    disabled: busy,
    testID: "sign-up-method-passkey",
    onPress: () => onChangeMethod("passkey"),
  };
}
