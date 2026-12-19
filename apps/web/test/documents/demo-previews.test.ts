import { describe, expect, test } from "bun:test";
import { DocumentInput, DocumentView } from "@kvitbit/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { createDocumentRoutes, routes } from "../../src/demo/documents";
import { isStatus, match } from "../../src/demo/router";
import { DEMO_WORKSPACE } from "../../src/demo/shell";
import { createDemoStore } from "../../src/demo/store";

const DOC = "0193a000-0000-7000-8000-000000000259";
const base = `/api/v1/workspaces/${DEMO_WORKSPACE.id}/documents`;

const callDemo = (path: string, body: Schema.Json = null) => {
  const found = match(routes, "POST", path);
  if (found === undefined) throw new Error(`No route for ${path}`);
  return found.route.respond({
    method: "POST",
    path,
    params: found.params,
    query: new URLSearchParams(),
    body,
  });
};

describe("document preview demo routes", () => {
  test("previews an email with the requested recipients, language and reminders", () => {
    expect(
      callDemo(`${base}/${DOC}/deliveries/preview`, {
        to: ["a@example.test"],
        language: "en",
        reminders: false,
      }),
    ).toMatchObject({
      to: ["a@example.test"],
      language: "en",
      subject: "Document 2026-0041",
      attachments: [{ filename: "2026-0041.pdf" }],
      armsReminders: false,
    });
    expect(callDemo(`${base}/${DOC}/deliveries/preview`, { purpose: "reminder" })).toMatchObject({
      subject: "Doklad 2026-0041",
      armsReminders: false,
    });
  });

  test("previews a final invoice and a credit note without numbering them", () => {
    const decodeDoc = Schema.decodeUnknownEffect(Schema.toCodecJson(DocumentView));
    const decode = (u: ReturnType<typeof callDemo>) => Effect.runSync(decodeDoc(u));
    expect(decode(callDemo(`${base}/${DOC}/final-invoice/preview`, {})).kind).toBe("invoice");
    const credit = decode(
      callDemo(`${base}/${DOC}/credit-notes/preview`, { reason: "x", lines: "full" }),
    );
    expect(credit.kind).toBe("credit_note");
    expect(credit.number).toBeNull();
  });

  test("returns 404 for unknown documents", () => {
    const missing = "0193a000-0000-7000-8000-000000009999";
    for (const suffix of ["deliveries/preview", "final-invoice/preview", "credit-notes/preview"]) {
      const res = callDemo(`${base}/${missing}/${suffix}`, {});
      expect(isStatus(res) && res.status).toBe(404);
    }
  });

  test("previews a template seed without saving a draft and rejects archived or missing templates", () => {
    const store = createDemoStore();
    const freshRoutes = createDocumentRoutes(store);
    const tplId = store.templates[0]?.id;
    if (tplId === undefined) throw new Error("Expected seeded demo template");
    const tplPath = `/api/v1/workspaces/${DEMO_WORKSPACE.id}/templates/${tplId}/preview-use`;
    const found = match(freshRoutes, "POST", tplPath);
    if (found === undefined) throw new Error(`No route for ${tplPath}`);

    const decoded = Effect.runSync(
      Schema.decodeUnknownEffect(Schema.toCodecJson(DocumentInput))(
        found.route.respond({
          method: "POST",
          path: tplPath,
          params: found.params,
          query: new URLSearchParams(),
          body: { patch: { note: "Patched seed note" } },
        }),
      ),
    );
    expect(decoded.kind).toBe("invoice");
    expect(decoded.note).toBe("Patched seed note");
    expect(decoded.lines).toHaveLength(1);

    // Missing template returns 404
    const missingPath = `/api/v1/workspaces/${DEMO_WORKSPACE.id}/templates/0193a000-0000-7000-8000-000000009999/preview-use`;
    const missingMatch = match(freshRoutes, "POST", missingPath);
    const missingRes = missingMatch?.route.respond({
      method: "POST",
      path: missingPath,
      params: missingMatch.params,
      query: new URLSearchParams(),
      body: {},
    });
    expect(isStatus(missingRes) && missingRes.status).toBe(404);

    // Archived template returns 409
    if (store.templates[0] !== undefined) store.templates[0].archived = true;
    const archivedRes = found.route.respond({
      method: "POST",
      path: tplPath,
      params: found.params,
      query: new URLSearchParams(),
      body: {},
    });
    expect(isStatus(archivedRes) && archivedRes.status).toBe(409);
  });
});
