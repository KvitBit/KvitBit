/** DPHKH1: placeholder builder (VetaD + VetaP only); replaced by the full form. */

import type { EpoBuilder } from "./model";
import { veta } from "./xml";

export const dphkh1: EpoBuilder = () => ({
  vety: [veta("VetaD", []), veta("VetaP", [])],
  summary: [],
  warnings: [],
});
