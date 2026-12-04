import { apiOrigin } from "../src/config/env";
import { nativeAuthPath } from "../src/features/auth/auth-links";

import { isGoogleCallback } from "../src/features/auth/google-sign-in-link";

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string {
  if (isGoogleCallback(path)) return initial ? "/sign-in" : "";
  return nativeAuthPath(path, apiOrigin());
}
