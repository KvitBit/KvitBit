import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";

const MAX_LINKS = 6;
const SAFE_LABEL = /^[A-Za-z][\w.-]{0,63}$/;
// SQLSTATE and Node system error codes name a failure class and carry no row data.
const SAFE_CODE = /^(?:[\dA-Z]{5}|E[A-Z]{2,30}|ERR_[A-Z_]{1,60})$/;

interface Link {
  readonly label: string;
  readonly next: unknown;
}

const causeLink = (cause: Cause.Cause<unknown>): Link => {
  const [reason] = cause.reasons;
  if (reason === undefined) return { label: "EmptyCause", next: undefined };
  if (Cause.isFailReason(reason)) return { label: "Fail", next: reason.error };
  if (Cause.isDieReason(reason)) return { label: "Die", next: reason.defect };
  return { label: "Interrupt", next: undefined };
};

const stringField = (cause: unknown, key: string, pattern: RegExp): string | undefined => {
  if (!Predicate.hasProperty(cause, key)) return undefined;
  const value = cause[key];
  return Predicate.isString(value) && pattern.test(value) ? value : undefined;
};

const objectLabel = (cause: unknown): string => {
  const label =
    stringField(cause, "_tag", SAFE_LABEL) ??
    (cause instanceof Error ? stringField(cause, "name", SAFE_LABEL) : undefined) ??
    "Object";
  const code = stringField(cause, "code", SAFE_CODE);
  return code === undefined ? label : `${label}(${code})`;
};

const link = (cause: unknown): Link => {
  if (Cause.isCause(cause)) return causeLink(cause);
  if (!Predicate.isObject(cause))
    return { label: Predicate.isString(cause) ? "String" : "Value", next: undefined };
  return {
    label: objectLabel(cause),
    next: Predicate.hasProperty(cause, "cause") ? cause.cause : undefined,
  };
};

const walk = (cause: unknown): string => {
  const labels: Array<string> = [];
  let current = cause;
  while (current !== undefined && labels.length < MAX_LINKS) {
    const { label, next } = link(current);
    labels.push(label);
    current = next;
  }
  return Arr.join(labels, " > ");
};

/**
 * Names a failure by the tags, error names and SQLSTATE or system codes along its cause chain,
 * for example `StoreUnavailable > SqlError > ConnectionError > error(57P01)`. It never reads
 * messages or stacks, which can hold query parameters or personal data.
 */
export const failureChain = (cause: unknown): string =>
  Result.try({ try: () => walk(cause), catch: () => "UnreadableFailure" as const }).pipe(
    Result.getOrElse(() => "UnreadableFailure"),
  );
