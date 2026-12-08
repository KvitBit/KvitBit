import type { Localized } from "@kvitbit/domain/contract";
import * as Rec from "effect/Record";
import type { AnyMessage } from "../types";
import { cs } from "./cs";
import { type EnCatalog, en } from "./en";
import { pl } from "./pl";
import { sk } from "./sk";
import { uk } from "./uk";
import { vi } from "./vi";

export { cs } from "./cs";
export { type EnCatalog, en, enSections } from "./en";
export { pl } from "./pl";
export { sk } from "./sk";
export { uk } from "./uk";
export { vi } from "./vi";

/** Closed union of every catalog key. */
export type MessageKey = keyof EnCatalog;

/** Every locale's catalog; a locale added to `LOCALES` fails here until it has one. */
export const catalogs: Localized<Readonly<Record<MessageKey, AnyMessage>>> = {
  cs,
  en,
  pl,
  sk,
  uk,
  vi,
};

export const MESSAGE_KEYS = Rec.keys(en);

const keySet: ReadonlySet<string> = new Set(MESSAGE_KEYS);

export const isMessageKey = (key: string): key is MessageKey => keySet.has(key);
