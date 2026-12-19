import type { LocaleSection } from "../types";
import type { EnCatalog } from "./en";
import { app } from "./vi/app";
import { auth } from "./vi/auth";
import { common } from "./vi/common";
import { documents } from "./vi/documents";
import { enums } from "./vi/enums";
import { errors } from "./vi/errors";
import { issues } from "./vi/issues";
import { mobile } from "./vi/mobile";
import { notifications } from "./vi/notifications";
import { publicScreens } from "./vi/public";
import { records } from "./vi/records";
import { settings } from "./vi/settings";
import { taxProfile } from "./vi/taxProfile";

/** Vietnamese catalog: exactly the keys of `en` (checked per section and as a whole). */
export const vi = {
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
} as const satisfies LocaleSection<"vi", EnCatalog>;
