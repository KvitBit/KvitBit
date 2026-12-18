import { afterEach, describe, expect, test } from "bun:test";
import { MCP_PDF_DOWNLOAD_PATH, MCP_PDF_DOWNLOAD_TTL_SECONDS } from "@kvitbit/api-contract";
import { Contacts } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { MCP_ORIGIN, makeMcpHarness } from "./harness";

const decodePdfResult = Schema.decodeUnknownPromise(
  Schema.Struct({
    uri: Schema.String,
    downloadUrl: Schema.String,
    expiresAt: Schema.String,
    mimeType: Schema.Literal("application/pdf"),
    filename: Schema.String,
    embedded: Schema.Boolean,
  }),
);

describe("MCP signed PDF download URLs", () => {
  const harnesses: Array<ReturnType<typeof makeMcpHarness>> = [];
  const makeHarness = () => {
    const h = makeMcpHarness();
    harnesses.push(h);
    return h;
  };

  afterEach(async () => {
    await Promise.all(Arr.map(harnesses.splice(0), (h) => h.dispose()));
  });

  test("get_document_pdf returns a signed HTTPS downloadUrl that serves the PDF without extra auth and expires after TTL", async () => {
    const h = makeHarness();
    const owner = h.addUser("Owner");
    const ownerCaller = await h.createWorkspace(owner);
    const rw = h.addReadWriteGrant(owner, ownerCaller.workspaceId);
    const ro = h.addReadOnlyGrant(owner, ownerCaller.workspaceId);

    const contact = await h.run(
      Effect.gen(function* () {
        const contacts = yield* Contacts;
        return yield* contacts.save(ownerCaller, {
          name: "Buyer s.r.o.",
          address: { city: "Praha", country: "CZ" },
          roles: ["customer"],
        });
      }),
    );

    const draftRes = await h.callTool(rw.token, "create_draft", {
      kind: "invoice",
      issuedOn: "2026-11-23",
      taxableSupplyOn: "2026-11-23",
      due: { inDays: 14 },
      currency: "CZK",
      contact: contact["id"],
      lines: [{ description: "Consulting", quantity: "1", unitPrice: "1000", vat: "standard" }],
    });
    expect(draftRes.result?.isError).toBe(false);
    const createdDoc = await Schema.decodeUnknownPromise(
      Schema.Struct({ document: Schema.Struct({ id: Schema.String }) }),
    )(draftRes.result?.structuredContent);
    const doc = createdDoc.document;

    const pdf = await h.callTool(ro.token, "get_document_pdf", {
      documentId: doc.id,
      template: "modern_minimal",
      language: "cs",
    });
    expect(pdf.result?.isError).toBe(false);

    const structured = await decodePdfResult(pdf.result?.structuredContent);
    expect(
      Str.startsWith(`${MCP_ORIGIN}${MCP_PDF_DOWNLOAD_PATH}?token=`)(structured.downloadUrl),
    ).toBe(true);
    expect(structured.embedded).toBe(true);

    const textBlock = Option.getOrUndefined(
      Arr.findFirst(pdf.result?.content ?? [], (c) => c["type"] === "text"),
    );
    expect(String(textBlock?.["text"])).toContain(structured.downloadUrl);

    const resourceLink = Option.getOrUndefined(
      Arr.findFirst(pdf.result?.content ?? [], (c) => c["type"] === "resource_link"),
    );
    expect(resourceLink?.["uri"]).toBe(structured.downloadUrl);
    expect(resourceLink?.["mimeType"]).toBe("application/pdf");
    expect(String(resourceLink?.["description"])).toContain(structured.expiresAt);

    const embeddedResource = Arr.findFirst(
      pdf.result?.content ?? [],
      (c) => c["type"] === "resource",
    );
    expect(embeddedResource._tag).toBe("Some");

    // Fetch the signed URL directly with NO Authorization header (as a bot or browser would).
    const parsedUrl = new URL(structured.downloadUrl);
    const downloadPath = `${parsedUrl.pathname}${parsedUrl.search}`;
    const downloadRes = await h.fetch(downloadPath, { method: "GET" });
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get("content-type")).toBe("application/pdf");
    expect(downloadRes.headers.get("content-disposition")).toContain("attachment;");
    expect(downloadRes.headers.get("cache-control")).toBe("private, no-store");
    expect(downloadRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(downloadRes.headers.get("referrer-policy")).toBe("no-referrer");

    const downloadedBytes = new Uint8Array(await downloadRes.arrayBuffer());
    expect(downloadedBytes.byteLength).toBeGreaterThan(0);

    // Tampered signature is rejected with 404.
    const tamperedRes = await h.fetch(`${downloadPath}x`, { method: "GET" });
    expect(tamperedRes.status).toBe(404);
    expect(tamperedRes.headers.get("cache-control")).toBe("private, no-store");

    // Malformed token is rejected with 404.
    const malformedRes = await h.fetch(`${MCP_PDF_DOWNLOAD_PATH}?token=not-a-valid-token`, {
      method: "GET",
    });
    expect(malformedRes.status).toBe(404);

    const another = await h.callTool(rw.token, "get_document_pdf", { documentId: doc.id });
    const anotherPdf = await decodePdfResult(another.result?.structuredContent);
    const anotherUrl = new URL(anotherPdf.downloadUrl);
    const anotherPath = `${anotherUrl.pathname}${anotherUrl.search}`;
    await h.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`delete from mcp_workspace_grants where id = ${ro.grantId}`;
        yield* sql`delete from auth.oauth_consent where id = ${ro.grantId}`;
      }),
    );
    expect((await h.fetch(downloadPath, { method: "GET" })).status).toBe(404);
    expect((await h.fetch(anotherPath, { method: "GET" })).status).toBe(200);

    // After TTL elapses, the signed URL expires and returns 404.
    await h.run(TestClock.adjust(Duration.seconds(MCP_PDF_DOWNLOAD_TTL_SECONDS + 1)));
    const expiredRes = await h.fetch(anotherPath, { method: "GET" });
    expect(expiredRes.status).toBe(404);
    expect(expiredRes.headers.get("cache-control")).toBe("private, no-store");
  });
});
