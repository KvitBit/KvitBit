import { apiOrigin } from "../src/config/env";
import { isGoogleCallback } from "../src/features/auth/google-sign-in-link";
import { nativeAuthPath } from "../src/features/shared/auth-links";

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string {
  if (isGoogleCallback(path)) return initial ? "/sign-in" : "";
  return nativeAuthPath(path, apiOrigin());
}
