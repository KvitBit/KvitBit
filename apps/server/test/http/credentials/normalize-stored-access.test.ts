import { describe, expect, test } from "bun:test";
import { ALL_SCOPES, READ_SCOPES } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { normalizeStoredAccess } from "../../../src/http/groups/credentials/helpers";

const isNewArea = (scope: string) =>
  Str.startsWith("notifications:")(scope) || Str.startsWith("webhooks:")(scope);

describe("normalizeStoredAccess", () => {
  test("preserves current read and read_write presets when stored scopes match", () => {
    expect(normalizeStoredAccess({ access: "read", scopes: READ_SCOPES })).toEqual({
      access: "read",
      scopes: READ_SCOPES,
    });
    expect(normalizeStoredAccess({ access: "read_write", scopes: ALL_SCOPES })).toEqual({
      access: "read_write",
      scopes: ALL_SCOPES,
    });
  });

  test("downgrades pre-ADR-0016 preset credentials to custom instead of widening display", () => {
    const legacyRead = Arr.filter(READ_SCOPES, (s) => !isNewArea(s));
    const legacyAll = Arr.filter(ALL_SCOPES, (s) => !isNewArea(s));

    expect(normalizeStoredAccess({ access: "read", scopes: legacyRead })).toEqual({
      access: "custom",
      scopes: legacyRead,
    });
    expect(normalizeStoredAccess({ access: "read_write", scopes: legacyAll })).toEqual({
      access: "custom",
      scopes: legacyAll,
    });
  });

  test("normalizes custom scope sets without widening", () => {
    expect(
      normalizeStoredAccess({ access: "custom", scopes: ["webhooks:write", "unknown:scope"] }),
    ).toEqual({
      access: "custom",
      scopes: ["webhooks:read", "webhooks:write"],
    });
  });
});
