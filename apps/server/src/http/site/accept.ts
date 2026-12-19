import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";

const quality = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/;
const qParameter = /^\s*q\s*=\s*(\S+)\s*$/;
const charset = /^\s*charset\s*=\s*(?:"utf-8"|utf-8)\s*$/;

const parseWeight = (q: string | undefined): number => {
  if (q === undefined) return 1;
  return quality.test(q) ? Number(q) : 0;
};

const readRange = (range: string) => {
  const [type, ...parameters] = Str.split(";")(Str.toLowerCase(range));
  const qIndex = Option.getOrElse(
    Arr.findFirstIndex(parameters, (parameter) => qParameter.test(parameter)),
    () => -1,
  );
  const q = qParameter.exec(parameters[qIndex] ?? "")?.[1];
  const mediaParameters = qIndex < 0 ? parameters : parameters.slice(0, qIndex);
  return {
    type: Str.trim(type),
    weight: parseWeight(q),
    matchesCharset: Arr.every(mediaParameters, (parameter) => charset.test(parameter)),
    specificity: mediaParameters.length,
  };
};

const bestWeight = (ranges: readonly ReturnType<typeof readRange>[], type: string) => {
  for (const match of [type, "text/*", "*/*"]) {
    const candidates = Arr.filter(ranges, (range) => range.type === match && range.matchesCharset);
    const specificity = Math.max(...Arr.map(candidates, (range) => range.specificity));
    const exact = Arr.filter(candidates, (range) => range.specificity === specificity);
    if (Arr.isArrayNonEmpty(exact)) return Math.max(...Arr.map(exact, (range) => range.weight));
  }
  return 0;
};

export const prefersMarkdown = (accept: string | undefined) => {
  const ranges = Arr.map(Str.split(",")(accept ?? ""), readRange);
  return bestWeight(ranges, "text/markdown") > bestWeight(ranges, "text/html");
};
