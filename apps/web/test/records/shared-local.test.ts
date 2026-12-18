import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { LocalStoreService, SiteRequest } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import { downloadUrl, uploadAttachment } from "../../src/page/records/shared.etsx";
import { testLocalStore } from "../support/local-store";

const PATH = "/api/v1/workspaces/acme/exports/job-1/file";

const download = (site: LocalStoreService["site"]) =>
  Effect.runPromise(
    downloadUrl({
      path: PATH,
      onSuccess: () => ({ ok: true, missing: false }),
      onFailure: (_failure, missing) => ({ ok: false, missing }),
    }).pipe(Effect.provide(testLocalStore({ site }))),
  );

let restoreFetch: () => void = () => undefined;
afterEach(() => restoreFetch());

describe("records browser helpers over LocalStore", () => {
  test("downloadUrl GETs the same-origin path through site", async () => {
    const seen: Array<SiteRequest> = [];
    const result = await download((request) => {
      seen.push(request);
      return Effect.succeed({ status: 200, headers: {}, body: new Uint8Array([1]) });
    });
    expect(result).toEqual({ ok: true, missing: false });
    expect(seen).toEqual([{ method: "GET", path: PATH }]);
  });

  test("downloadUrl flags a 404 as missing and other failures as not missing", async () => {
    const reply = (status: number) => () =>
      Effect.succeed({ status, headers: {}, body: new Uint8Array() });
    expect(await download(reply(404))).toEqual({ ok: false, missing: true });
    expect(await download(reply(500))).toEqual({ ok: false, missing: false });
  });

  test("uploadAttachment posts the file as multipart through the typed client", async () => {
    const attachmentId = "0193a000-0000-7000-8000-000000000003";
    const expenseId = "0193a000-0000-7000-8000-000000000002";
    const sent: Array<Request> = [];
    const spy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        (...[input, init]: Parameters<typeof fetch>) => {
          sent.push(new Request(input, init));
          return Promise.resolve(
            Response.json(
              {
                id: attachmentId,
                expenseId,
                name: "receipt.pdf",
                contentType: "application/pdf",
                bytes: 3,
                sha256: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
                createdAt: "2026-12-01T00:00:00Z",
              },
              { status: 201 },
            ),
          );
        },
        { preconnect: () => undefined },
      ),
    );
    restoreFetch = () => spy.mockRestore();
    const file = new File([new Uint8Array([1, 2, 3])], "receipt.pdf", { type: "application/pdf" });
    const result = await Effect.runPromise(
      uploadAttachment({
        workspaceId: "0193a000-0000-7000-8000-000000000001",
        expenseId,
        file,
        onSuccess: (attachment) => attachment,
        onFailure: (failure) => failure,
      }).pipe(Effect.provide(testLocalStore())),
    );
    expect(result).toMatchObject({ id: attachmentId, name: "receipt.pdf", bytes: 3 });
    expect(sent[0]?.method).toBe("POST");
    expect(new URL(sent[0]?.url ?? "").pathname).toBe(
      "/api/v1/workspaces/0193a000-0000-7000-8000-000000000001/expenses/0193a000-0000-7000-8000-000000000002/attachments",
    );
    const form = await sent[0]?.formData();
    const part = form?.get("file");
    expect(part instanceof File ? part.name : null).toBe("receipt.pdf");
  });
});
