/** @jsxImportSource @kvitbit/effect-ui-jsx */
import type { OAuthProviderId } from "@kvitbit/api-contract";
import { OAUTH_PROVIDER_ICONS } from "@kvitbit/ui-port";
import { type Markup, svgImage } from "./html";
import { Button, type ButtonOptions } from "./kit";

export const OAuthProviderIcon = ({ provider }: { readonly provider: OAuthProviderId }): Markup => {
  if (provider === "google") {
    return <span aria-hidden="true" class="kb-google-logo" />;
  }
  const { viewBox, path } = OAUTH_PROVIDER_ICONS[provider];
  const image = svgImage(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"><path fill="black" d="${path}"/></svg>`,
  );
  return <span aria-hidden="true" class="kb-oauth-logo" style={{ maskImage: `url("${image}")` }} />;
};

export const GoogleButton = (
  options: Pick<ButtonOptions, "label" | "disabled" | "busy" | "onClick">,
) => (
  <Button
    {...options}
    class="kb-google-button"
    icon={<span aria-hidden="true" class="kb-google-logo" />}
  />
);

export const OAuthProviderButton = ({
  provider,
  ...options
}: Pick<ButtonOptions, "label" | "disabled" | "busy" | "onClick"> & {
  readonly provider: OAuthProviderId;
}): Markup => {
  if (provider === "google") return <GoogleButton {...options} />;
  return (
    <Button
      {...options}
      class="kb-oauth-button"
      icon={<OAuthProviderIcon provider={provider} />}
      testId={`oauth-${provider}`}
    />
  );
};
