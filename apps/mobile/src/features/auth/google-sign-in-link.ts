import * as Str from "effect/String";

export const googleCallback = "kvitbit://auth/google";
const codePattern = /^[A-Za-z0-9_-]{43}$/u;

export const isGoogleCallback = (href: string): boolean =>
  href === googleCallback || Str.startsWith(`${googleCallback}?`)(href);

export const googleCallbackCode = (href: string): string | null => {
  if (!isGoogleCallback(href)) return null;
  const query = new URLSearchParams(Str.slice(googleCallback.length)(href));
  const code = query.get("code");
  return !query.has("error") && code !== null && codePattern.test(code) ? code : null;
};
