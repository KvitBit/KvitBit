import { describe, expect, test } from "bun:test";
import { PayloadTooLarge, Unauthorized } from "@kvitbit/api-contract";
import { Invalid, NotFound } from "@kvitbit/domain/contract";
import { dispositionFileName } from "@kvitbit/ui-port";
import { describeError } from "@kvitbit/ui-port/api";
import { bearer, sessionCookie } from "@kvitbit/ui-port/api/transport";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import {
  apiUrl,
  authHeaders,
  downloadedFile,
  errorFromResponse,
  fileUriRef,
  idbBlobStoreKey,
  indexedDbBlobRef,
  objectUrlRef,
  PersistedSavedFileRef,
  parseJson,
  safeFileName,
  savedFileDisplayUri,
  unavailableReceiptRef,
} from "./http";

describe("transfer http helpers", () => {
  test("apiUrl joins origin, /api/v1 and path and drops undefined query values", () => {
    expect(apiUrl("https://kvitbit.com/", "/workspaces/w/expenses")).toBe(
      "https://kvitbit.com/api/v1/workspaces/w/expenses",
    );
    expect(
      apiUrl("https://a.cz", "reports/vat/export", {
        format: "csv",
        groupBy: undefined,
        from: "2026-01-01",
      }),
    ).toBe("https://a.cz/api/v1/reports/vat/export?format=csv&from=2026-01-01");
  });

  test("authHeaders sends the bearer on Android and nothing with the cookie", () => {
    expect(authHeaders(bearer("tok"))).toEqual({ authorization: "Bearer tok" });
    Redacted.make("sec").pipe(bearer, authHeaders, expect).toEqual({ authorization: "Bearer sec" });
    expect(authHeaders(sessionCookie)).toEqual({});
  });

  test("errorFromResponse decodes declared error bodies", () => {
    const invalid = errorFromResponse({
      status: 422,
      body: {
        _tag: "Invalid",
        issues: [{ path: ["file"], code: "attachment.type_rejected" }],
      },
    });
    expect(invalid).toBeInstanceOf(Invalid);
    expect(
      errorFromResponse({ status: 401, body: { _tag: "Unauthorized", reason: "expired" } }),
    ).toBeInstanceOf(Unauthorized);
    expect(
      errorFromResponse({ status: 404, body: { _tag: "NotFound", entity: "Expense", id: "x" } }),
    ).toBeInstanceOf(NotFound);
    expect(
      errorFromResponse({ status: 413, body: { _tag: "PayloadTooLarge", limitBytes: 10 } }),
    ).toBeInstanceOf(PayloadTooLarge);
  });

  test("errorFromResponse falls back by status", () => {
    expect(errorFromResponse({ status: 0, body: null })._tag).toBe("Offline");
    expect(errorFromResponse({ status: 413, body: "too big" })).toBeInstanceOf(PayloadTooLarge);
    expect(errorFromResponse({ status: 502, body: "<html>", requestId: "req-1" })).toEqual({
      _tag: "Unexpected",
      status: 502,
      requestId: "req-1",
    });
    expect(describeError(errorFromResponse({ status: 500, body: null })).surface).toBe("banner");
  });

  test("parseJson and safeFileName", () => {
    expect(parseJson("")).toBeNull();
    expect(parseJson('{"a":1}')).toEqual({ a: 1 });
    expect(parseJson("nope")).toBe("nope");
    expect(safeFileName("VAT report 2026/Q1.csv")).toBe("VAT-report-2026-Q1.csv");
    expect(safeFileName("///")).toBe("file");
  });

  test("dispositionFileName prefers the UTF-8 name, then the quoted name, then the fallback", () => {
    const name = (header: string | null) => dispositionFileName({ header, fallback: "f.zip" });
    expect(name(`attachment; filename="export_.zip"; filename*=UTF-8''export-%C4%8Dt.zip`)).toBe(
      "export-čt.zip",
    );
    expect(name('attachment; filename="kvitbit-export-2026-12-04.zip"')).toBe(
      "kvitbit-export-2026-12-04.zip",
    );
    expect(name("attachment; filename=plain.zip")).toBe("plain.zip");
    expect(name(`attachment; filename*=UTF-8''%E0%A4%A; filename="safe.zip"`)).toBe("safe.zip");
    expect(name('attachment; filename="  workspace/backup.zip  "')).toBe("workspace-backup.zip");
    expect(name('attachment; filename=".."')).toBe("f.zip");
    expect(name("attachment")).toBe("f.zip");
    expect(name(null)).toBe("f.zip");
  });

  test("downloadedFile falls back to the request's name and media type", () => {
    const request = { filename: "f.zip", contentType: "application/zip" };
    const ref = fileUriRef("file:///cache/r");
    expect(downloadedFile({ ref, size: 2, request, disposition: null, contentType: "" })).toEqual({
      ref,
      name: "f.zip",
      contentType: "application/zip",
      size: 2,
    });
    expect(
      downloadedFile({
        ref,
        size: 2,
        request: { filename: "f.bin" },
        disposition: 'attachment; filename="x.csv"',
        contentType: null,
      }),
    ).toEqual({ ref, name: "x.csv", contentType: "application/octet-stream", size: 2 });
    expect(
      downloadedFile({ ref, size: 2, request, disposition: null, contentType: "text/csv" })
        .contentType,
    ).toBe("text/csv");
  });

  test("SavedFileRef decodes legacy strings, formats display URIs, and encodes canonically", () => {
    const decode = (input: typeof PersistedSavedFileRef.Encoded) =>
      Effect.runSync(Schema.decodeEffect(PersistedSavedFileRef)(input));
    const encode = (input: typeof PersistedSavedFileRef.Type) =>
      Effect.runSync(Schema.encodeEffect(PersistedSavedFileRef)(input));

    expect(decode("file:///cache/a.pdf")).toEqual(fileUriRef("file:///cache/a.pdf"));
    expect(decode("blob:https://kvitbit.test/123")).toEqual(
      objectUrlRef("blob:https://kvitbit.test/123"),
    );
    expect(decode("data:image/png;base64,AA==")).toEqual(
      objectUrlRef("data:image/png;base64,AA=="),
    );
    expect(decode("idb:user-1:key-1")).toEqual(
      indexedDbBlobRef({ userId: "user-1", key: "key-1" }),
    );
    expect(decode("idb:bare-key")).toEqual(indexedDbBlobRef({ userId: "anon", key: "bare-key" }));
    expect(decode("missing-receipt:k1")).toEqual(unavailableReceiptRef("k1"));

    const idb = indexedDbBlobRef({ userId: "u1", key: "k1" });
    expect(decode(idb)).toEqual(idb);
    expect(encode(idb)).toEqual(idb);
    expect(idbBlobStoreKey(idb)).toBe("u1:k1");

    expect(savedFileDisplayUri(fileUriRef("file:///a.png"))).toBe("file:///a.png");
    expect(savedFileDisplayUri(objectUrlRef("blob:1"))).toBe("blob:1");
    expect(savedFileDisplayUri(idb)).toBeNull();
    expect(savedFileDisplayUri(unavailableReceiptRef("k1"))).toBeNull();
    expect(Effect.runSync(Effect.succeed(true))).toBe(true);
  });
});
