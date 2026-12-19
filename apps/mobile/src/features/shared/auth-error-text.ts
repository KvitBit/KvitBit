import { describeError, type UiError } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";

/**
 * Banner copy for an auth failure. An issue with an empty path (`auth.passkey_failed`,
 * `auth.sole_owner`, ...) is the form-level summary (ui-port-contracts 2.6), so its own text
 * replaces the generic `error.invalid` ("Some fields need your attention.").
 */
export const authErrorText = (error: UiError) => {
  const view = describeError(error);
  return Option.match(
    Arr.findFirst(view.issues, (issue) => issue.path.length === 0),
    { onNone: () => view.text, onSome: (issue) => issue.text },
  );
};
