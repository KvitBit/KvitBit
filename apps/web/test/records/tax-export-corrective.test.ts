import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { IsoDate, TaxExportView } from "@kvitbit/domain/contract";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type * as Reports from "../../src/page/records/reports.etsx";
import * as TaxExport from "../../src/page/records/tax-export.etsx";
import { runCommand } from "../documents/fixtures";
import { ctxFor, WS } from "../support";

const route: Reports.Route = { _tag: "Reports", ws: WS, report: "vat_summary", period: "2026" };
const ctx = ctxFor({ route, today: "2026-12-08", locale: "en" });
const M = TaxExport.Message;

const run = (
  messages: ReadonlyArray<TaxExport.Message>,
  model = TaxExport.init(ctx).model,
): TaxExport.Model =>
  Arr.reduce(messages, model, (current, message) => TaxExport.update(current, message, ctx).model);

const render = async (model: TaxExport.Model): Promise<string> => {
  const panel = Html.component({
    name: "TaxExportCorrectiveFixture",
    model: TaxExport.Model,
    message: TaxExport.Message,
  }).make({
    init: () => model,
    update: ($) => $.model,
    view: (h, current) =>
      renderActions(h, TaxExport.view(current, ctx, createSend<TaxExport.Message>(Symbol("t")))),
  });
  const { html } = await Effect.runPromise(HtmlServer.renderToHtml(panel, {}));
  return html;
};

const VIEW: TaxExportView = {
  form: "DPHDP3",
  period: {
    year: 2026,
    month: 11,
    quarter: null,
    from: IsoDate.make("2026-11-01"),
    to: IsoDate.make("2026-11-30"),
  },
  filename: "DPHDP3-2026-11-D.xml",
  summary: [],
  warnings: [{ code: "previous_filing_mismatch", severity: "error", subject: "2" }],
  blocked: false,
};
const viewJson = Effect.runSync(Schema.encodeEffect(Schema.toCodecJson(TaxExportView))(VIEW));

const read = (name: string, text: string) => ({ name, text });
/** `filledIn` changes the form once, which starts file epoch 1. */
const EPOCH = 1;

/** Every corrective input filled, so each case shows which ones the form actually sends. */
const filledIn = (form: TaxExport.Model["form"], filingType: TaxExport.Model["filingType"]) => [
  M.ChangedOffice({ office: "451" }),
  M.ChangedForm({ form }),
  M.ChangedFilingType({ filingType }),
  M.ChangedCorrective({ field: "discoveredOn", value: "2026-12-01" }),
  M.ChangedCorrective({ field: "callReference", value: "123456/24/2001-50523-702846" }),
  M.ChangedCorrective({ field: "reason", value: "  Opravený doklad FV-2026-0042.  " }),
  M.ChangedCorrective({ field: "lastKnownTax", value: "12500" }),
  M.ChangedCorrective({ field: "lastKnownLoss", value: "0" }),
  M.ReadPreviousFilings({ epoch: EPOCH, files: [read("B.xml", "<Pisemnost>B</Pisemnost>")] }),
];

interface Captured {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

const previewRequest = async (model: TaxExport.Model): Promise<Captured> => {
  const submitted = TaxExport.update(model, M.SubmittedPreview(), ctx);
  const captured: Array<Captured> = [];
  const message = await runCommand({
    commands: submitted.commands,
    fetch: async (incoming) => {
      captured.push({ method: incoming.method, url: incoming.url, body: await incoming.json() });
      return Response.json(viewJson);
    },
  });
  const [request] = captured;
  if (message._tag !== "LoadedPreview" || request === undefined) {
    throw new Error(`Preview did not load: ${message._tag}`);
  }
  return request;
};

describe("tax export corrective filings", () => {
  test("corrective inputs show only for D, E and N filings and only where the form takes them", async () => {
    const regular = await render(run(filledIn("DPHDP3", "B")));
    expect(regular).not.toContain("tax-export-corrective");

    const vat = await render(run(filledIn("DPHDP3", "D")));
    expect(vat).toContain("Corrective filing");
    for (const id of ["tax-export-discovered", "tax-export-reason", "tax-export-previous"]) {
      expect(vat).toContain(id);
    }
    expect(vat).not.toContain("tax-export-call");
    expect(vat).not.toContain("tax-export-last-tax");
    expect(vat).toContain('accept=".xml,application/xml,text/xml"');
    expect(vat).toContain("B.xml");

    const khFound = run(filledIn("DPHKH1", "N"));
    const khFoundHtml = await render(khFound);
    expect(khFoundHtml).toContain("tax-export-discovered");
    expect(khFoundHtml).not.toContain("tax-export-call");
    expect(khFoundHtml).not.toContain("tax-export-previous");
    const khCall = await render(run([M.ChangedKhTrigger({ trigger: "call" })], khFound));
    expect(khCall).toContain("tax-export-call");
    expect(khCall).not.toContain("tax-export-discovered");

    const sh = await render(run(filledIn("DPHSHV", "N")));
    expect(sh).toContain("tax-export-previous");
    expect(sh).toContain("every subsequent one filed for the period");
    expect(sh).not.toContain("tax-export-discovered");
    expect(sh).not.toContain("tax-export-reason");

    const dpfo = await render(run(filledIn("DPFDP7", "E")));
    for (const id of ["tax-export-discovered", "tax-export-reason", "tax-export-last-tax"]) {
      expect(dpfo).toContain(id);
    }
    expect(dpfo).toContain("tax-export-last-loss");
    expect(dpfo).not.toContain("tax-export-previous");
  });

  test("the preview is a POST whose body carries only the corrective fields that apply", async () => {
    const vat = await previewRequest(run(filledIn("DPHDP3", "E")));
    expect(vat.method).toBe("POST");
    expect(new URL(vat.url).pathname).toBe(
      `/api/v1/workspaces/${ctx.workspace?.id}/tax-exports/DPHDP3/preview`,
    );
    expect(vat.body).toEqual({
      year: 2026,
      month: 11,
      office: "451",
      filingType: "E",
      discoveredOn: "2026-12-01",
      reason: "Opravený doklad FV-2026-0042.",
      previousFilings: ["<Pisemnost>B</Pisemnost>"],
    });

    const khFound = await previewRequest(run(filledIn("DPHKH1", "E")));
    expect(khFound.body).toMatchObject({ discoveredOn: "2026-12-01" });
    expect(khFound.body).not.toHaveProperty("callReference");
    expect(khFound.body).not.toHaveProperty("reason");
    const khCall = await previewRequest(
      run([M.ChangedKhTrigger({ trigger: "call" })], run(filledIn("DPHKH1", "N"))),
    );
    expect(khCall.body).toMatchObject({ callReference: "123456/24/2001-50523-702846" });
    expect(khCall.body).not.toHaveProperty("discoveredOn");

    const sh = await previewRequest(run(filledIn("DPHSHV", "N")));
    expect(sh.body).toEqual({
      year: 2026,
      month: 11,
      office: "451",
      filingType: "N",
      previousFilings: ["<Pisemnost>B</Pisemnost>"],
    });

    const dpfo = await previewRequest(run(filledIn("DPFDP7", "D")));
    expect(dpfo.body).toEqual({
      year: 2025,
      office: "451",
      filingType: "D",
      expenseMode: "flat_60",
      discoveredOn: "2026-12-01",
      reason: "Opravený doklad FV-2026-0042.",
      lastKnownTax: 12500,
      lastKnownLoss: 0,
    });

    const overpaid = await previewRequest(
      run(
        [M.ChangedCorrective({ field: "lastKnownTax", value: "-1200" })],
        run(filledIn("DPFDP7", "E")),
      ),
    );
    expect(overpaid.body).toMatchObject({ lastKnownTax: -1200, lastKnownLoss: 0 });

    // Leaving a corrective type keeps the inputs but sends none of them.
    const regular = await previewRequest(
      run([M.ChangedFilingType({ filingType: "O" })], run(filledIn("DPFDP7", "D"))),
    );
    expect(regular.body).toEqual({
      year: 2025,
      office: "451",
      filingType: "O",
      expenseMode: "flat_60",
    });
  });

  test("inputs core would reject show field errors and send nothing", async () => {
    const call = run([
      ...filledIn("DPHKH1", "N"),
      M.ChangedKhTrigger({ trigger: "call" }),
      M.ChangedCorrective({ field: "callReference", value: "123/24" }),
    ]);
    const callSubmit = TaxExport.update(call, M.SubmittedPreview(), ctx);
    expect(callSubmit.commands ?? []).toEqual([]);
    expect(await render(callSubmit.model)).toContain("Use the format 123456/24/2001-50523-702846.");

    const amounts = run([
      ...filledIn("DPFDP7", "D"),
      M.ChangedCorrective({ field: "lastKnownTax", value: "12 500,50" }),
      M.ChangedCorrective({ field: "lastKnownLoss", value: "-5" }),
      M.SubmittedPreview(),
    ]);
    const amountsHtml = await render(amounts);
    expect(amountsHtml).toContain("Enter a whole amount in CZK.");
    expect(amountsHtml).toContain("Enter a whole amount in CZK, zero or more.");

    const date = TaxExport.update(
      run([
        ...filledIn("DPHDP3", "D"),
        M.ChangedCorrective({ field: "discoveredOn", value: "1.12.2026" }),
      ]),
      M.SubmittedPreview(),
      ctx,
    );
    expect(date.commands ?? []).toEqual([]);
    expect(await render(date.model)).toContain("Enter a valid date.");

    const reason = run([
      ...filledIn("DPHDP3", "D"),
      M.ChangedCorrective({ field: "reason", value: Arr.join(Arr.replicate("x", 4001), "") }),
    ]);
    expect(TaxExport.update(reason, M.SubmittedPreview(), ctx).commands ?? []).toEqual([]);

    // Two picks read at once can pass the count check separately; the later one is refused.
    const many = run([
      ...filledIn("DPHSHV", "N"),
      M.ReadPreviousFilings({
        epoch: EPOCH,
        files: Arr.makeBy(12, (index) => read(`N${index}.xml`, "<Pisemnost/>")),
      }),
    ]);
    expect(many.previousFilings).toHaveLength(1);
    expect(await render(many)).toContain("Add at most 12 files of up to 512 KiB each.");
  });

  test("chosen XML files are read as text, listed in order, removable, and reset by a form change", async () => {
    const start = run(filledIn("DPHDP3", "D"));
    const added = TaxExport.update(
      start,
      M.AddedPreviousFilings({
        files: [
          new File(["<Pisemnost>D1</Pisemnost>"], "D1.xml", { type: "text/xml" }),
          new File(["<Pisemnost>D2</Pisemnost>"], "D2.xml", { type: "text/xml" }),
        ],
      }),
      ctx,
    );
    expect(added.commands?.length).toBe(1);
    const message = await runCommand({ commands: added.commands });
    expect(message).toEqual(
      M.ReadPreviousFilings({
        epoch: EPOCH,
        files: [
          read("D1.xml", "<Pisemnost>D1</Pisemnost>"),
          read("D2.xml", "<Pisemnost>D2</Pisemnost>"),
        ],
      }),
    );
    const listed = run([message], added.model);
    expect(Arr.map(listed.previousFilings, (file) => [file.id, file.name])).toEqual([
      [1, "B.xml"],
      [2, "D1.xml"],
      [3, "D2.xml"],
    ]);
    const html = await render(listed);
    expect(html).toContain("tax-export-previous-list");
    expect(html).toContain('aria-label="Remove D1.xml"');

    const removed = run([M.RemovedPreviousFiling({ id: 2 })], listed);
    expect(Arr.map(removed.previousFilings, (file) => file.name)).toEqual(["B.xml", "D2.xml"]);
    expect(run([M.ChangedForm({ form: "DPHSHV" })], removed).previousFilings).toEqual([]);

    expect(
      TaxExport.update(start, M.AddedPreviousFilings({ files: [] }), ctx).commands,
    ).toBeUndefined();

    const failing = TaxExport.update(
      start,
      M.AddedPreviousFilings({
        files: [
          Object.assign(new File(["x"], "gone.xml"), {
            arrayBuffer: () => Promise.reject(new Error("gone")),
          }),
        ],
      }),
      ctx,
    );
    const failed = await runCommand({ commands: failing.commands });
    expect(failed).toEqual(M.FailedPreviousFilings({ epoch: EPOCH, name: "gone.xml" }));
    expect(await render(run([failed], failing.model))).toContain(
      "gone.xml couldn't be read. Choose the file again.",
    );
  });

  test("file sets are checked before reading, older EPO encodings decode, and stale reads are dropped", async () => {
    const start = run(filledIn("DPHDP3", "D"));
    const big = TaxExport.update(
      start,
      M.AddedPreviousFilings({ files: [new File([new Uint8Array(512 * 1024 + 1)], "big.xml")] }),
      ctx,
    );
    expect(big.commands).toBeUndefined();
    const bigHtml = await render(big.model);
    expect(bigHtml).toContain("big.xml is larger than 512 KiB.");
    expect(bigHtml).toContain(
      'aria-describedby="tax-export-previous-hint tax-export-previous-error"',
    );

    const many = TaxExport.update(
      start,
      M.AddedPreviousFilings({
        files: Arr.makeBy(12, (index) => new File(["<Pisemnost/>"], `N${index}.xml`)),
      }),
      ctx,
    );
    expect(many.commands).toBeUndefined();
    expect(await render(many.model)).toContain("Add at most 12 files of up to 512 KiB each.");

    const declaration = '<?xml version="1.0" encoding="windows-1250"?><Pisemnost>';
    const cp1250 = new File(
      [new TextEncoder().encode(declaration), new Uint8Array([0xe8]), "</Pisemnost>"],
      "D.xml",
    );
    const added = TaxExport.update(start, M.AddedPreviousFilings({ files: [cp1250] }), ctx);
    const message = await runCommand({ commands: added.commands });
    expect(message).toEqual(
      M.ReadPreviousFilings({
        epoch: EPOCH,
        files: [read("D.xml", `${declaration}č</Pisemnost>`)],
      }),
    );

    // The form changed while the files were read: they belong to the old form.
    const switched = run(
      [M.ChangedForm({ form: "DPHSHV" }), M.ChangedFilingType({ filingType: "N" })],
      added.model,
    );
    const stale = run(
      [message, M.FailedPreviousFilings({ epoch: EPOCH, name: "D.xml" })],
      switched,
    );
    expect(stale.previousFilings).toEqual([]);
    expect(stale.filingError).toBeNull();
  });

  test("a previous-filing check names the file and the download POSTs the same body", async () => {
    const loaded = run([
      ...filledIn("DPHDP3", "D"),
      M.ReadPreviousFilings({ epoch: EPOCH, files: [read("D1.xml", "<Pisemnost>D1</Pisemnost>")] }),
      M.SubmittedPreview(),
      M.LoadedPreview({ seq: 1, result: VIEW }),
    ]);
    const html = await render(loaded);
    expect(html).toContain("File 2: D1.xml");
    expect(html).toContain("The figures are differences against the previous filings.");

    const download = TaxExport.update(loaded, M.RequestedDownload(), ctx);
    const captured: Array<Captured> = [];
    const done = await runCommand({
      commands: download.commands,
      fetch: async (incoming) => {
        captured.push({ method: incoming.method, url: incoming.url, body: await incoming.json() });
        return new Response("<Pisemnost/>", {
          headers: { "content-type": "application/xml; charset=utf-8" },
        });
      },
    });
    expect(done).toEqual(M.CompletedDownload());
    expect(captured).toHaveLength(1);
    const [request] = captured;
    expect(request?.method).toBe("POST");
    expect(new URL(request?.url ?? "").pathname).toBe(
      `/api/v1/workspaces/${ctx.workspace?.id}/tax-exports/DPHDP3`,
    );
    expect(request?.body).toEqual({
      year: 2026,
      month: 11,
      office: "451",
      filingType: "D",
      discoveredOn: "2026-12-01",
      reason: "Opravený doklad FV-2026-0042.",
      previousFilings: ["<Pisemnost>B</Pisemnost>", "<Pisemnost>D1</Pisemnost>"],
    });
  });

  test("a refused download reports the failure and keeps the panel usable", async () => {
    const loaded = run([
      ...filledIn("DPHDP3", "D"),
      M.SubmittedPreview(),
      M.LoadedPreview({ seq: 1, result: VIEW }),
    ]);
    const download = TaxExport.update(loaded, M.RequestedDownload(), ctx);
    expect(download.model.downloading).toBe(true);
    const failed = await runCommand({
      commands: download.commands,
      fetch: () => new Response("boom", { status: 500 }),
    });
    expect(failed._tag).toBe("FailedDownload");
    const after = run([failed], download.model);
    expect(after.downloading).toBe(false);
    expect(after.downloadError).not.toBeNull();
  });
});
