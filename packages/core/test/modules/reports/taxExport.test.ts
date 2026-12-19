import { describe, expect, test } from "bun:test";
import type { Caller, TaxExportQuery, TaxProfile } from "@kvitbit/domain/contract";
import { Forbidden, Invalid, IsoDate, Reports, Unavailable } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as EffectString from "effect/String";
import { Epo } from "../../../src/modules/reports";
import type { InMemoryPortsLive } from "../../../src/testing";
import { ReportsSourceFake, ReportsTestLayer } from "../../../src/testing";
import { account, member, runTest, WORKSPACE_A, WORKSPACE_B } from "../../helpers";
import type { TestCaller } from "../../helpers/callerContext";
import { withoutStackTrace } from "../../helpers/run";
import { document, expense } from "./fixtures";

type Services =
  | Layer.Success<typeof ReportsTestLayer>
  | Layer.Success<ReturnType<typeof InMemoryPortsLive>>
  | TestCaller;

const run = <A, E>(caller: Caller, body: Effect.Effect<A, E, Services>) =>
  runTest(caller, Effect.provide(body, ReportsTestLayer));

const TAXPAYER = {
  name: "Jan Novák",
  legalForm: null,
  ico: "12345678",
  dic: "CZ8012311234",
  street: "Dlouhá 12",
  city: "Praha",
  postalCode: "110 00",
  country: "CZ",
  email: "jan@example.cz",
  phone: null,
};

const seed = (withTaxpayer: boolean, legalForm: string | null = null) =>
  Effect.flatMap(ReportsSourceFake, (fake) =>
    fake.seed({
      documents: [document(1), document(2, { taxPoint: IsoDate.make("2026-10-30") })],
      expenses: [expense(1)],
      taxRegimes: [
        {
          workspaceId: WORKSPACE_A,
          effectiveFrom: IsoDate.make("2020-01-01"),
          regime: "vat_payer",
        },
      ],
      taxpayers: withTaxpayer ? [{ workspaceId: WORKSPACE_A, ...TAXPAYER, legalForm }] : [],
    }),
  );

const NOV: TaxExportQuery = { form: "DPHDP3", year: 2026, month: 11, office: "451" };

const preview = (
  caller: Caller,
  q: TaxExportQuery = NOV,
  withTaxpayer = true,
  legalForm: string | null = null,
) =>
  run(
    caller,
    Effect.andThen(
      seed(withTaxpayer, legalForm),
      Effect.flatMap(Reports, (r) => r.taxExportPreview(caller, q)),
    ),
  );

const file = (caller: Caller, q: TaxExportQuery = NOV, withTaxpayer = true) =>
  run(
    caller,
    Effect.andThen(
      seed(withTaxpayer),
      Effect.flatMap(Reports, (r) =>
        Effect.flatMap(r.taxExportFile(caller, q), (download) =>
          download.bytes.pipe(
            Stream.runCollect,
            Effect.map((chunks) => ({
              filename: download.filename,
              contentType: download.contentType,
              text: new TextDecoder().decode(
                Uint8Array.from(EffectArray.flatMap(chunks, (c) => [...c])),
              ),
            })),
          ),
        ),
      ),
    ),
  );

describe("Reports.taxExportPreview / taxExportFile", () => {
  test("a preview names the file and period and is not blocked", async () => {
    const exit = await preview(member("owner"));
    expect(Exit.isSuccess(exit) && exit.value).toMatchObject({
      form: "DPHDP3",
      filename: "DPHDP3-2026-11.xml",
      period: { year: 2026, month: 11, quarter: null, from: "2026-11-01", to: "2026-11-30" },
      blocked: false,
    });
  });

  test("the file is UTF-8 EPO XML for MOJE daně", async () => {
    const exit = await file(member("accountant"));
    expect(Exit.isSuccess(exit) && exit.value.filename).toBe("DPHDP3-2026-11.xml");
    expect(Exit.isSuccess(exit) && exit.value.contentType).toBe("application/xml; charset=utf-8");
    expect(
      Exit.isSuccess(exit) &&
        EffectString.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<Pisemnost')(
          exit.value.text,
        ),
    ).toBe(true);
    expect(Exit.isSuccess(exit) && exit.value.text).toContain('<DPHDP3 verzePis="03.01.04">');
  });

  test("without the taxpayer's DIČ the preview is blocked and no file is produced", async () => {
    const exit = await preview(member("owner"), NOV, false);
    expect(Exit.isSuccess(exit) && exit.value.blocked).toBe(true);
    expect(Exit.isSuccess(exit) && exit.value.warnings).toContainEqual({
      code: "missing_taxpayer_dic",
      severity: "error",
    });
    const blocked = await file(member("owner"), NOV, false);
    expect(blocked.pipe(withoutStackTrace)).toEqual(
      Exit.fail(
        Invalid.make({
          issues: [
            {
              path: ["form"],
              code: "report.export_invalid",
              params: { reason: "tax_export_blocked" },
            },
          ],
        }),
      ),
    );
  });

  test("an invalid period is Invalid before anything is read", async () => {
    const exit = await preview(member("owner"), { ...NOV, quarter: 4 });
    const error = Exit.isFailure(exit)
      ? exit.cause.pipe(Cause.findErrorOption, Option.getOrUndefined)
      : undefined;
    expect(error).toMatchObject({
      _tag: "Invalid",
      issues: [{ path: ["month"], params: { reason: "month_or_quarter" } }],
    });
  });

  test("the person type follows the legal form unless chosen; a mismatch blocks", async () => {
    const quarterKh: TaxExportQuery = { form: "DPHKH1", year: 2026, quarter: 4, office: "451" };
    const [inferred, chosenF, sro] = await Promise.all([
      preview(member("owner"), quarterKh, true, "112"),
      preview(member("owner"), { ...NOV, subjectType: "F" }, true, "s.r.o."),
      preview(member("owner"), NOV, true, "s.r.o."),
    ]);
    const error = Exit.isFailure(inferred)
      ? inferred.cause.pipe(Cause.findErrorOption, Option.getOrUndefined)
      : undefined;
    expect(error).toMatchObject({
      _tag: "Invalid",
      issues: [{ path: ["quarter"], params: { reason: "monthly_for_legal_person" } }],
    });
    expect(Exit.isSuccess(chosenF) && chosenF.value).toMatchObject({
      blocked: true,
      warnings: [{ code: "subject_type_mismatch", severity: "error" }],
    });
    expect(Exit.isSuccess(sro) && sro.value).toMatchObject({ blocked: false, warnings: [] });
  });

  test("the income tax return is a natural person's only", async () => {
    const exit = await Effect.runPromiseExit(
      Epo.parseTaxExportQuery({
        form: "DPFDP7",
        year: 2025,
        office: "451",
        subjectType: "P",
      }),
    );
    const error = Exit.isFailure(exit)
      ? exit.cause.pipe(Cause.findErrorOption, Option.getOrUndefined)
      : undefined;
    expect(error).toMatchObject({
      _tag: "Invalid",
      issues: [{ path: ["subjectType"], params: { reason: "natural_person_form" } }],
    });
  });

  test("DPFDP7 reads the Workspace's Tax Profile and only that Workspace's", async () => {
    const withProfile = (workspaceId: typeof WORKSPACE_A) =>
      run(
        member("accountant"),
        ReportsSourceFake.pipe(
          Effect.flatMap((fake) =>
            fake.seed({
              taxProfiles: [
                {
                  workspaceId,
                  profile: {
                    workplaceCode: "3001",
                    defaultExpenseMode: "actual",
                    czNace: "620100",
                  },
                },
              ],
            }),
          ),
          Effect.andThen(
            Effect.flatMap(Reports, (r) =>
              Effect.andThen(
                seed(true),
                r.taxExportPreview(member("accountant"), {
                  form: "DPFDP7",
                  year: 2025,
                  office: "451",
                }),
              ),
            ),
          ),
        ),
      );
    const [own, other] = await Promise.all([withProfile(WORKSPACE_A), withProfile(WORKSPACE_B)]);
    expect(Exit.isSuccess(own) && own.value.taxProfile).toEqual({
      applied: true,
      officeCode: undefined,
      workplaceCode: "3001",
      expenseMode: "actual",
    });
    expect(Exit.isSuccess(own) && EffectArray.map(own.value.warnings, (w) => w.code)).toContain(
      "dpfo_profile_applied",
    );
    expect(Exit.isSuccess(other) && other.value.taxProfile).toEqual({ applied: false });
  });

  test("VAT forms carry no tax profile use", async () => {
    const exit = await preview(member("owner"));
    expect(Exit.isSuccess(exit) && exit.value.taxProfile).toBeUndefined();
  });

  test("tax preview and download surface a source outage before building an export", async () => {
    const caller = member("owner");
    const exit = await run(
      caller,
      Effect.gen(function* () {
        const fake = yield* ReportsSourceFake;
        yield* Ref.set(fake.unavailable, true);
        const reports = yield* Reports;
        const previewError = yield* Effect.flip(reports.taxExportPreview(caller, NOV));
        const fileError = yield* Effect.flip(reports.taxExportFile(caller, NOV));
        return [previewError, fileError];
      }),
    );
    const outage = Unavailable.make({ dependency: "database" });
    expect(exit).toEqual(Exit.succeed([outage, outage]));
  });

  test("tax exports need report.export", async () => {
    const exits = await Promise.all([
      preview(account()),
      preview(member("member", { scopes: ["documents:read"] })),
    ]);
    const denied = Exit.fail(Forbidden.make({ action: "report.export" }));
    const download = await file(account());
    expect(download.pipe(withoutStackTrace)).toEqual(denied);
    for (const exit of exits) {
      expect(exit.pipe(withoutStackTrace)).toEqual(denied);
    }
  });

  test("another Workspace's taxpayer is never used", async () => {
    const exit = await run(
      member("owner"),
      ReportsSourceFake.pipe(
        Effect.flatMap((fake) =>
          fake.seed({ taxpayers: [{ workspaceId: WORKSPACE_B, ...TAXPAYER }] }),
        ),
        Effect.andThen(Effect.flatMap(Reports, (r) => r.taxExportPreview(member("owner"), NOV))),
      ),
    );
    expect(Exit.isSuccess(exit) && exit.value.blocked).toBe(true);
  });
});

// The Tax Profile holds names, rodná čísla and health facts: `taxProfile.export`, not
// `report.export`, decides whether a DPFDP7 export carries it.
describe("Reports.taxExport: the Tax Profile needs taxProfile.export", () => {
  const PERSONAL: TaxProfile = {
    firstName: "Jan",
    lastName: "Novák",
    birthNumber: "8001011234",
    workplaceCode: "3001",
    defaultExpenseMode: "actual",
    spouse: { firstName: "Eva", lastName: "Nováková", birthDate: IsoDate.make("1985-04-02") },
    children: [{ id: "a", firstName: "Petr", lastName: "Novák", birthNumber: "1506011239" }],
    years: {
      "2025": {
        spouseMonths: 12,
        spouseZtppMonths: 4,
        disability: "degree_3",
        disabilityMonths: 12,
        ztppMonths: 12,
        children: { a: { order: 1, months: 12, ztppMonths: 6 } },
      },
    },
  };
  const DPFO: TaxExportQuery = { form: "DPFDP7", year: 2025, office: "451" };

  const dpfo = (caller: Caller, profile: TaxProfile | null, query: TaxExportQuery = DPFO) =>
    run(
      caller,
      Effect.gen(function* () {
        const fake = yield* ReportsSourceFake;
        yield* fake.seed({
          taxProfiles: profile === null ? [] : [{ workspaceId: WORKSPACE_A, profile }],
        });
        yield* seed(true);
        const reports = yield* Reports;
        const view = yield* reports.taxExportPreview(caller, query);
        const download = yield* reports.taxExportFile(caller, query);
        const chunks = yield* Stream.runCollect(download.bytes);
        const xml = new TextDecoder().decode(
          Uint8Array.from(EffectArray.flatMap(chunks, (c) => [...c])),
        );
        return { view, xml };
      }),
    );
  const codes = (view: { readonly warnings: ReadonlyArray<{ readonly code: string }> }) =>
    EffectArray.map(view.warnings, (w) => w.code);
  const PERSONAL_DATA = ["8001011234", "1506011239", "Nováková", "Eva", "Petr"];

  test("only a compatible, uncleared workplace default reaches the XML", async () => {
    const office = { ...DPFO, office: "461" as const };
    const exportXml = async (profile: TaxProfile, query: TaxExportQuery) => {
      const exit = await dpfo(member("owner"), profile, query);
      if (!Exit.isSuccess(exit)) throw Cause.squash(exit.cause);
      return exit.value.xml;
    };
    expect(await exportXml(PERSONAL, office)).toContain('c_pracufo="3001"');
    expect(await exportXml(PERSONAL, { ...office, workplace: "" })).not.toContain("c_pracufo");
    expect(await exportXml(PERSONAL, DPFO)).not.toContain("c_pracufo");
    expect(await exportXml({ ...PERSONAL, officeCode: "451" }, DPFO)).not.toContain("c_pracufo");
    expect(await exportXml({ workplaceCode: "9999" }, DPFO)).toContain('c_pracufo="9999"');
  });

  test("an owner or admin session, an accountant session and a workspace:write token get it", async () => {
    const exits = await Promise.all(
      EffectArray.map(
        [
          member("owner"),
          member("admin"),
          member("accountant"),
          member("owner", { scopes: ["reports:read", "workspace:write"] }),
        ],
        (caller) => dpfo(caller, PERSONAL),
      ),
    );
    for (const exit of exits) {
      if (!Exit.isSuccess(exit)) throw Cause.squash(exit.cause);
      const { view, xml } = exit.value;
      expect(view.taxProfile).toMatchObject({ applied: true, workplaceCode: "3001" });
      expect(codes(view)).toContain("dpfo_profile_applied");
      expect(codes(view)).not.toContain("dpfo_profile_withheld");
      for (const value of PERSONAL_DATA) expect(xml).toContain(value);
    }
  });

  test("a member session and a reports:read token get the return without it, and a warning", async () => {
    const without = await dpfo(member("owner"), null);
    if (!Exit.isSuccess(without)) throw Cause.squash(without.cause);
    const exits = await Promise.all(
      EffectArray.map(
        [
          member("member"),
          member("owner", { scopes: ["reports:read"] }),
          member("admin", { scopes: ["reports:read", "workspace:read"] }),
        ],
        (caller) => dpfo(caller, PERSONAL),
      ),
    );
    for (const exit of exits) {
      if (!Exit.isSuccess(exit)) throw Cause.squash(exit.cause);
      const { view, xml } = exit.value;
      // Built exactly as without a profile: no defaults, rows or relief from it.
      expect(xml).toBe(without.value.xml);
      expect(view).toEqual({
        ...without.value.view,
        warnings: [
          ...without.value.view.warnings,
          { code: "dpfo_profile_withheld", severity: "warning" },
        ],
      });
      expect(view.taxProfile).toEqual({ applied: false });
      for (const value of PERSONAL_DATA) expect(xml).not.toContain(value);
    }
  });

  test("without a profile nothing is withheld", async () => {
    const exit = await dpfo(member("member"), null);
    if (!Exit.isSuccess(exit)) throw Cause.squash(exit.cause);
    expect(codes(exit.value.view)).not.toContain("dpfo_profile_withheld");
    expect(exit.value.view.taxProfile).toEqual({ applied: false });
  });
});
