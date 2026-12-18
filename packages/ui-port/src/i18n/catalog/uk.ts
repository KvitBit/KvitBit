import type { LocaleSection } from "../types";
import type { EnCatalog } from "./en";
import { app } from "./uk/app";
import { auth } from "./uk/auth";
import { common } from "./uk/common";
import { documents } from "./uk/documents";
import { enums } from "./uk/enums";
import { errors } from "./uk/errors";
import { issues } from "./uk/issues";
import { mobile } from "./uk/mobile";
import { notifications } from "./uk/notifications";
import { publicScreens } from "./uk/public";
import { records } from "./uk/records";
import { settings } from "./uk/settings";
import { taxProfile } from "./uk/taxProfile";

/** Ukrainian catalog: exactly the keys of `en` (checked per section and as a whole). */
export const uk = {
  ...common,
  ...errors,
  ...issues,
  ...enums,
  ...publicScreens,
  ...auth,
  ...app,
  ...documents,
  ...records,
  ...settings,
  ...taxProfile,
  ...notifications,
  ...mobile,
} as const satisfies LocaleSection<"uk", EnCatalog>;
