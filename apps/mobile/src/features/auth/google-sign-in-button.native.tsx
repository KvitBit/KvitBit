import { useFonts } from "expo-font";
import { Image, Platform, Pressable, StyleSheet, Text } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useAppTheme } from "../../theme/theme-provider";
import { forkFeatureEffect } from "../ui-effect";
import type { GoogleSignInProps } from "./google-sign-in-button";
import { useGoogleSignIn } from "./use-google-sign-in";

// biome-ignore lint/style/noCommonJs: Metro expects a static require for a bundled font asset.
const fonts = { GoogleSansMedium: require("../../../assets/brand/google-sans-medium.ttf") };
// biome-ignore lint/style/noCommonJs: Metro expects a static require for a bundled image asset.
const logo = require("../../../assets/brand/google-g.png");

const colors = {
  light: { backgroundColor: "#FFFFFF", borderColor: "#747775", color: "#1F1F1F" },
  dark: { backgroundColor: "#131314", borderColor: "#8E918F", color: "#E3E3E3" },
};

export function GoogleSignInButton(props: GoogleSignInProps) {
  const { local } = useI18n();
  const { effective } = useAppTheme();
  const { available, submit } = useGoogleSignIn(props);
  const [fontLoaded, fontError] = useFonts(fonts);
  if (!(available && (fontLoaded || fontError !== null))) return null;

  const dark = effective.scheme === "dark";
  const disabled = props.disabled === true || props.busy;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled, busy: props.busy }}
      disabled={disabled}
      style={[styles.button, dark ? styles.dark : styles.light, disabled && styles.disabled]}
      testID="google-sign-in"
      onPress={() => {
        forkFeatureEffect(submit());
      }}
    >
      <Image source={logo} style={styles.logo} resizeMode="contain" />
      <Text style={[styles.label, dark ? styles.darkLabel : styles.lightLabel]}>
        {local({ en: "Continue with Google", cs: "Pokračovat přes Google" })}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    alignSelf: "center",
    alignItems: "center",
    flexDirection: "row",
    minHeight: 40,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: Platform.OS === "ios" ? 16 : 12,
    gap: Platform.OS === "ios" ? 12 : 10,
  },
  light: { backgroundColor: colors.light.backgroundColor, borderColor: colors.light.borderColor },
  dark: { backgroundColor: colors.dark.backgroundColor, borderColor: colors.dark.borderColor },
  disabled: { opacity: 0.5 },
  logo: { width: 18, height: 18 },
  label: { fontFamily: "GoogleSansMedium", fontSize: 14, lineHeight: 20 },
  lightLabel: { color: colors.light.color },
  darkLabel: { color: colors.dark.color },
});
