import {
  EMAIL_FIELDS,
  EMAIL_LANGUAGES,
  EMAIL_PURPOSES,
  type EmailTexts,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { issue } from "./rules";

export const emailTextIssues = (texts: EmailTexts | undefined) =>
  Arr.flatMap(EMAIL_PURPOSES, (purpose) =>
    Arr.flatMap(EMAIL_LANGUAGES, (language) =>
      Arr.flatMap(EMAIL_FIELDS, ([field, max]) =>
        Str.trim(texts?.[purpose]?.[language]?.[field] ?? "").length > max
          ? [issue(["emailTexts", purpose, language, field], "request.malformed")]
          : [],
      ),
    ),
  );
