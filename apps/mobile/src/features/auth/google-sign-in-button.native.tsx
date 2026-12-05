import type { OAuthProviderId } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import { useFonts } from "expo-font";
import { Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useAppTheme } from "../../theme/theme-provider";
import { forkFeatureEffect } from "../ui-effect";
import type { GoogleSignInProps } from "./google-sign-in-button";
import { useOAuthSignIn } from "./use-google-sign-in";

// biome-ignore lint/style/noCommonJs: Metro expects a static require for a bundled font asset.
const fonts = { GoogleSansMedium: require("../../../assets/brand/google-sans-medium.ttf") };
// biome-ignore lint/style/noCommonJs: Metro expects a static require for a bundled image asset.
const logo = require("../../../assets/brand/google-g.png");

const colors = {
  light: { backgroundColor: "#FFFFFF", borderColor: "#747775", color: "#1F1F1F" },
  dark: { backgroundColor: "#131314", borderColor: "#8E918F", color: "#E3E3E3" },
};

const PROVIDER_LABELS: Readonly<
  Record<OAuthProviderId, { readonly en: string; readonly cs: string }>
> = {
  google: { en: "Continue with Google", cs: "Pokračovat přes Google" },
  github: { en: "Continue with GitHub", cs: "Pokračovat přes GitHub" },
  gitlab: { en: "Continue with GitLab", cs: "Pokračovat přes GitLab" },
  chatgpt: { en: "Continue with ChatGPT", cs: "Pokračovat přes ChatGPT" },
};

export function GoogleSignInButton(props: GoogleSignInProps) {
  const { local } = useI18n();
  const { effective } = useAppTheme();
  const { providers, submit } = useOAuthSignIn(props);
  const [fontLoaded, fontError] = useFonts(fonts);
  if (!isReadyToRender(providers, fontLoaded || fontError !== null)) return null;

  const dark = effective.scheme === "dark";
  const disabled = props.disabled === true || props.busy;

  return (
    <View style={styles.stack}>
      {Arr.map(providers, (provider) => (
        <OAuthProviderRow
          key={provider}
          provider={provider}
          label={local(PROVIDER_LABELS[provider])}
          dark={dark}
          disabled={disabled}
          busy={props.busy}
          onPress={() => {
            forkFeatureEffect(submit(provider));
          }}
        />
      ))}
    </View>
  );
}

function isReadyToRender(providers: ReadonlyArray<OAuthProviderId>, fontReady: boolean): boolean {
  return providers.length > 0 && (!Arr.contains(providers, "google") || fontReady);
}

function OAuthProviderRow({
  provider,
  label,
  dark,
  disabled,
  busy,
  onPress,
}: {
  readonly provider: OAuthProviderId;
  readonly label: string;
  readonly dark: boolean;
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly onPress: () => void;
}) {
  const isGoogle = provider === "google";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      style={[styles.button, dark ? styles.dark : styles.light, disabled && styles.disabled]}
      testID={isGoogle ? "google-sign-in" : `oauth-sign-in-${provider}`}
      onPress={onPress}
    >
      {isGoogle ? <Image source={logo} style={styles.logo} resizeMode="contain" /> : null}
      <Text
        style={[
          isGoogle ? styles.googleLabel : styles.label,
          dark ? styles.darkLabel : styles.lightLabel,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 10, alignItems: "center" },
  button: {
    alignSelf: "center",
    alignItems: "center",
    flexDirection: "row",
    minHeight: 48,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: Platform.OS === "ios" ? 16 : 12,
    gap: Platform.OS === "ios" ? 12 : 10,
  },
  light: { backgroundColor: colors.light.backgroundColor, borderColor: colors.light.borderColor },
  dark: { backgroundColor: colors.dark.backgroundColor, borderColor: colors.dark.borderColor },
  disabled: { opacity: 0.5 },
  logo: { width: 18, height: 18 },
  googleLabel: { fontFamily: "GoogleSansMedium", fontSize: 14, lineHeight: 20 },
  label: { fontSize: 14, fontWeight: "500", lineHeight: 20 },
  lightLabel: { color: colors.light.color },
  darkLabel: { color: colors.dark.color },
});
