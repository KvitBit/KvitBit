import type { LocaleSection } from "../types";
import type { EnCatalog } from "./en";
import { app } from "./sk/app";
import { auth } from "./sk/auth";
import { common } from "./sk/common";
import { documents } from "./sk/documents";
import { enums } from "./sk/enums";
import { errors } from "./sk/errors";
import { issues } from "./sk/issues";
import { mobile } from "./sk/mobile";
import { notifications } from "./sk/notifications";
import { publicScreens } from "./sk/public";
import { records } from "./sk/records";
import { settings } from "./sk/settings";
import { taxProfile } from "./sk/taxProfile";

/** Slovak catalog: exactly the keys of `en` (checked per section and as a whole). */
export const sk = {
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
} as const satisfies LocaleSection<"sk", EnCatalog>;
