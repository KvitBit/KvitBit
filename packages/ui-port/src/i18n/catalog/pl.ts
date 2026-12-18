import type { LocaleSection } from "../types";
import type { EnCatalog } from "./en";
import { app } from "./pl/app";
import { auth } from "./pl/auth";
import { common } from "./pl/common";
import { documents } from "./pl/documents";
import { enums } from "./pl/enums";
import { errors } from "./pl/errors";
import { issues } from "./pl/issues";
import { mobile } from "./pl/mobile";
import { notifications } from "./pl/notifications";
import { publicScreens } from "./pl/public";
import { records } from "./pl/records";
import { settings } from "./pl/settings";
import { taxProfile } from "./pl/taxProfile";

/** Polish catalog: exactly the keys of `en` (checked per section and as a whole). */
export const pl = {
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
} as const satisfies LocaleSection<"pl", EnCatalog>;
