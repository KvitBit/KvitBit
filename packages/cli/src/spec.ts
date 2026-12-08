/**
 * `effect/cli` flags and arguments named and described by the shared CLI spec in
 * `@kvitbit/api-contract`, so help text and `/docs/cli` say the same thing.
 */
import type { CliArgSpec, CliFlagSpec } from "@kvitbit/api-contract";
import * as Argument from "effect/cli/Argument";
import * as Flag from "effect/cli/Flag";

export const textFlag = (spec: CliFlagSpec) =>
  Flag.String(spec.name).pipe(Flag.withDescription(spec.description));

export const intFlag = (spec: CliFlagSpec) =>
  Flag.Int(spec.name).pipe(Flag.withDescription(spec.description));

/** A switch that is off unless given. */
export const switchFlag = (spec: CliFlagSpec) =>
  Flag.Boolean(spec.name).pipe(Flag.withDescription(spec.description), Flag.withDefault(false));

export const textArgument = (spec: CliArgSpec) =>
  Argument.String(spec.name).pipe(Argument.withDescription(spec.description));
