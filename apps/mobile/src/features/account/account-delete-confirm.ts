import * as Fn from "effect/Function";
import * as Str from "effect/String";

const normalize = (value: string) => Str.toLowerCase(Str.trim(value));

/**
 * Account deletion is confirmed by typing the user's own email, matching the web page. A missing
 * or empty email never confirms.
 */
export const confirmsOwnEmail: {
  (typed: string): (email: string | undefined) => boolean;
  (email: string | undefined, typed: string): boolean;
} = Fn.dual(
  2,
  (email: string | undefined, typed: string): boolean =>
    email !== undefined && email.length > 0 && normalize(typed) === normalize(email),
);
