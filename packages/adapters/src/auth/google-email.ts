import * as Str from "effect/String";

export const googleEmailAllowed = (input: {
  readonly email: string;
  readonly hostedDomain: string | undefined;
  readonly confirmingInvitation: boolean;
  readonly signingInWithLinkedAccount: boolean;
  readonly linkingFromSession: boolean;
}): boolean => {
  if (
    !input.confirmingInvitation &&
    (input.signingInWithLinkedAccount || input.linkingFromSession)
  ) {
    return true;
  }
  const parts = Str.split(Str.toLowerCase(input.email), "@");
  const domain = parts[1];
  if (parts.length !== 2 || domain === undefined || domain === "") return false;
  return (
    domain === "gmail.com" ||
    (input.hostedDomain !== undefined && Str.toLowerCase(input.hostedDomain) === domain)
  );
};
