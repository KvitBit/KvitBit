/** Czech company identifier (IČO) mod-11 checksum validation. */

import * as EffectArray from "effect/Array";

const ICO_FORMAT = /^\d{8}$/;

/**
 * Czech IČO validity (adapted from Deskohub packages/ares): exactly eight digits and the check
 * digit `(11 − (weighted sum mod 11)) mod 10`, the first seven digits weighted 8 down to 2.
 */
export const isValidIco = (ico: string): boolean => {
  if (!ICO_FORMAT.test(ico)) return false;
  const digits = EffectArray.map(EffectArray.fromIterable(ico), Number);
  const weightedSum = EffectArray.reduce(
    digits.slice(0, 7),
    0,
    (sum, digit, index) => sum + digit * (8 - index),
  );
  return (11 - (weightedSum % 11)) % 10 === digits[7];
};
