import type { OAuthProviderId } from "@kvitbit/api-contract";
import { OAUTH_PROVIDER_ICONS } from "@kvitbit/ui-port";
import { Image } from "react-native";
import Svg, { Path } from "react-native-svg";
import { useTheme } from "../../theme/theme-provider";

// biome-ignore lint/style/noCommonJs: Metro expects a static require for a bundled image asset.
const googleLogo = require("../../../assets/brand/google-g.png");

export function OAuthProviderIcon({
  provider,
  size = 18,
}: {
  readonly provider: OAuthProviderId;
  readonly size?: number;
}) {
  const theme = useTheme();
  if (provider === "google") {
    return <Image source={googleLogo} style={{ width: size, height: size }} resizeMode="contain" />;
  }
  const { viewBox, path } = OAUTH_PROVIDER_ICONS[provider];
  return (
    <Svg width={size} height={size} viewBox={viewBox}>
      <Path fill={theme.colors.onSurface} d={path} />
    </Svg>
  );
}
