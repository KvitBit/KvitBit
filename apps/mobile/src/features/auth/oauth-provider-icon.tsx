import type { OAuthProviderId } from "@kvitbit/api-contract";
import { OAUTH_PROVIDER_ICONS } from "@kvitbit/ui-port";
import { Image } from "react-native";
import { VectorPath } from "../../ui/icon";

// biome-ignore lint/style/noCommonJs: Metro expects a static require for a bundled image asset.
const googleLogo = require("../../../assets/brand/google-g.png");

export function OAuthProviderIcon({
  provider,
  size = 18,
}: {
  readonly provider: OAuthProviderId;
  readonly size?: number;
}) {
  if (provider === "google") {
    return <Image source={googleLogo} style={{ width: size, height: size }} resizeMode="contain" />;
  }
  const { viewBox, path } = OAUTH_PROVIDER_ICONS[provider];
  return <VectorPath viewBox={viewBox} path={path} size={size} color="onSurface" />;
}
