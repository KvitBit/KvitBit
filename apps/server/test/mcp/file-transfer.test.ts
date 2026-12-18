import { afterEach, describe, expect, test } from "bun:test";
import {
  BRANDING_IMAGE_MAX_BYTES,
  MCP_TRANSFER_PATH,
  MCP_TRANSFER_TTL_SECONDS,
  McpFileTransfer,
} from "@kvitbit/api-contract";
import { CurrencyCode, ExpenseId, Expenses, IsoDate } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { MCP_ORIGIN, makeMcpHarness } from "./harness";

const decodeLink = Schema.decodeUnknownPromise(Schema.Struct({ result: McpFileTransfer }));
const decodeConfirmed = Schema.decodeUnknownPromise(
  Schema.TaggedStruct("Confirmed", { result: McpFileTransfer }),
);
const decodePreview = Schema.decodeUnknownPromise(
  Schema.Struct({ confirmationToken: Schema.String }),
);
const decodeAttachment = Schema.decodeUnknownPromise(
  Schema.Struct({ id: Schema.String, contentType: Schema.String }),
);
const decodeTools = Schema.decodeUnknownPromise(
  Schema.Struct({ tools: Schema.Array(Schema.Struct({ name: Schema.String })) }),
);

const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

const padded = (size: number) => {
  const bytes = new Uint8Array(size);
  bytes.set(PNG);
  return bytes;
};

const form = (bytes: Uint8Array, type: string, name: string) => {
  const body = new FormData();
  body.append("file", new File([bytes], name, { type }));
  return body;
};

const pathOf = (url: string) => {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
};

describe("MCP signed file transfers", () => {
  const harnesses: Array<ReturnType<typeof makeMcpHarness>> = [];
  const setup = async () => {
    const h = makeMcpHarness();
    harnesses.push(h);
    const owner = h.addUser("Owner");
    const caller = await h.createWorkspace(owner);
    const rw = h.addReadWriteGrant(owner, caller.workspaceId);
    const ro = h.addReadOnlyGrant(owner, caller.workspaceId);
    const expenseId = await h.run(
      Effect.gen(function* () {
        const expenses = yield* Expenses;
        const expense = yield* expenses.record(caller, {
          status: "incomplete",
          supplier: { manual: { name: "Taxi" } },
          issuedOn: IsoDate.make("2026-11-20"),
          currency: CurrencyCode.make("CZK"),
        });
        return yield* Schema.decodeUnknownEffect(ExpenseId)(expense["id"]);
      }),
    );
    return { h, owner, caller, rw, ro, expenseId };
  };

  afterEach(async () => {
    await Promise.all(Arr.map(harnesses.splice(0), (h) => h.dispose()));
  });

  test("advertises transfer tools only to grants that may run them", async () => {
    const { h, rw, ro } = await setup();
    const names = async (token: string) =>
      Arr.map(
        (await decodeTools((await h.rpc(token, "tools/list")).json["result"])).tools,
        (t) => t.name,
      );
    const write = await names(rw.token);
    for (const tool of [
      "expenses_attach",
      "branding_put_image",
      "branding_get_image",
      "branding_preview_pdf",
      "reports_export",
      "reports_export_file",
    ]) {
      expect(write).toContain(tool);
    }
    const read = await names(ro.token);
    expect(read).not.toContain("expenses_attach");
    expect(read).not.toContain("branding_put_image");
    const denied = await h.callTool(ro.token, "expenses_attach", { params: { expenseId: "x" } });
    expect(denied.result?.isError).toBe(true);
  });

  test("uploads an expense attachment through a bounded signed link", async () => {
    const { h, rw, expenseId } = await setup();
    const call = await h.callTool(rw.token, "expenses_attach", { params: { expenseId } });
    expect(call.result?.isError).toBe(false);
    const { result: link } = await decodeLink(call.result?.structuredContent);
    expect(link.direction).toBe("upload");
    expect(link.method).toBe("POST");
    expect(Str.startsWith(`${MCP_ORIGIN}${MCP_TRANSFER_PATH}?token=`)(link.url)).toBe(true);
    expect(link.upload?.field).toBe("file");
    expect(link.upload?.contentTypes).toContain("application/pdf");
    const path = pathOf(link.url);

    expect((await h.fetch(path, { method: "GET" })).status).toBe(405);
    const wrongType = await h.fetch(path, {
      method: "POST",
      body: "plain",
      headers: { "content-type": "text/plain" },
    });
    expect(wrongType.status).toBe(415);

    const uploaded = await h.fetch(path, {
      method: "POST",
      body: form(new TextEncoder().encode("%PDF-1.4 receipt"), "application/pdf", "receipt.pdf"),
    });
    expect(uploaded.status).toBe(201);
    expect(uploaded.headers.get("cache-control")).toBe("private, no-store");
    const attachment = await decodeAttachment(await uploaded.json());
    expect(attachment.contentType).toBe("application/pdf");

    const unsupported = await h.fetch(path, {
      method: "POST",
      body: form(new Uint8Array([1, 2, 3]), "application/zip", "a.zip"),
    });
    expect(unsupported.status).toBeGreaterThanOrEqual(400);
    expect(unsupported.status).toBeLessThan(500);
  });

  test("confirms a branding image upload, rejects oversized files, and serves the image", async () => {
    const { h, rw } = await setup();
    const args = { params: { image: "logo" } };
    const preview = await h.callTool(rw.token, "branding_put_image", args);
    const { confirmationToken } = await decodePreview(preview.result?.structuredContent);
    const confirmed = await h.callTool(rw.token, "branding_put_image", {
      ...args,
      confirm: true,
      confirmationToken,
    });
    const { result: link } = await decodeConfirmed(confirmed.result?.structuredContent);
    expect(link.method).toBe("PUT");
    expect(link.upload?.maxBytes).toBe(BRANDING_IMAGE_MAX_BYTES);
    const path = pathOf(link.url);

    const oversized = await h.fetch(path, {
      method: "PUT",
      body: form(padded(BRANDING_IMAGE_MAX_BYTES + 128 * 1024), "image/png", "big.png"),
    });
    expect(oversized.status).toBe(413);
    const justOver = await h.fetch(path, {
      method: "PUT",
      body: form(padded(BRANDING_IMAGE_MAX_BYTES + 1), "image/png", "big.png"),
    });
    expect(justOver.status).toBe(413);

    const put = await h.fetch(path, { method: "PUT", body: form(PNG, "image/png", "logo.png") });
    expect(put.status).toBe(200);

    const get = await h.callTool(rw.token, "branding_get_image", args);
    const { result: download } = await decodeLink(get.result?.structuredContent);
    expect(download.direction).toBe("download");
    expect(download.method).toBe("GET");
    const image = await h.fetch(pathOf(download.url), { method: "GET" });
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(image.headers.get("referrer-policy")).toBe("no-referrer");
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(PNG);
  });

  test("downloads a report export and validates arguments before minting", async () => {
    const { h, rw } = await setup();
    const bad = await h.callTool(rw.token, "reports_export", {
      params: { report: "revenue" },
      query: { format: "docx", from: "2026-01-01", to: "2026-12-31" },
    });
    expect(bad.error !== undefined || bad.result?.isError === true).toBe(true);

    const call = await h.callTool(rw.token, "reports_export", {
      params: { report: "revenue" },
      query: { format: "csv", from: "2026-01-01", to: "2026-12-31" },
    });
    const { result: link } = await decodeLink(call.result?.structuredContent);
    const file = await h.fetch(pathOf(link.url), { method: "GET" });
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toContain("text/csv");
    expect(file.headers.get("cache-control")).toBe("private, no-store");
  });

  test("links stay bound to their workspace, live grant, and expiry", async () => {
    const { h, rw, expenseId } = await setup();
    const tamper = await h.fetch(`${MCP_TRANSFER_PATH}?token=not-a-token`, { method: "GET" });
    expect(tamper.status).toBe(404);

    // A grant for another workspace cannot reach this workspace's expense.
    const stranger = h.addUser("Stranger");
    const other = await h.createWorkspace(stranger);
    const foreign = h.addReadWriteGrant(stranger, other.workspaceId);
    const foreignCall = await h.callTool(foreign.token, "expenses_attach", {
      params: { expenseId },
    });
    const { result: foreignLink } = await decodeLink(foreignCall.result?.structuredContent);
    expect(foreignLink.url).toContain(MCP_TRANSFER_PATH);
    const foreignUpload = await h.fetch(pathOf(foreignLink.url), {
      method: "POST",
      body: form(new TextEncoder().encode("%PDF-1.4"), "application/pdf", "r.pdf"),
    });
    expect(foreignUpload.status).toBe(404);

    const logo = await h.callTool(rw.token, "branding_get_image", { params: { image: "logo" } });
    const { result: first } = await decodeLink(logo.result?.structuredContent);

    // Revoking the grant invalidates its unexpired links.
    await h.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`delete from mcp_workspace_grants where id = ${rw.grantId}`;
        yield* sql`delete from auth.oauth_consent where id = ${rw.grantId}`;
      }),
    );
    expect((await h.fetch(pathOf(first.url), { method: "GET" })).status).toBe(404);

    // Links expire after the TTL.
    const later = await h.callTool(foreign.token, "reports_export", {
      params: { report: "revenue" },
      query: { format: "csv", from: "2026-01-01", to: "2026-12-31" },
    });
    const { result: expiring } = await decodeLink(later.result?.structuredContent);
    expect((await h.fetch(pathOf(expiring.url), { method: "GET" })).status).toBe(200);
    await h.run(TestClock.adjust(Duration.seconds(MCP_TRANSFER_TTL_SECONDS + 1)));
    expect((await h.fetch(pathOf(expiring.url), { method: "GET" })).status).toBe(404);
  });
});
