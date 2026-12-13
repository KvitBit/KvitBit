import { afterEach, describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { entityTag } from "@kvitbit/api-contract";
import { IsoDate, TaxProfile, type TaxProfileView } from "@kvitbit/domain/contract";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as Remote from "../../src/app/remote";
import { init, Message, type Route, update, view } from "../../src/page/settings/settings";
import {
  candidateOf,
  draftOf,
  hintsOf,
  payloadOf,
  TaxProfileMessage,
} from "../../src/page/settings/tax-profile-state";
import { mockWire, run } from "../public/wire";
import { ctxFor, DEMO_WORKSPACE, WS } from "../support";

const route: Route = { _tag: "Settings", ws: WS, section: "taxProfile" };
const TODAY = "2026-11-26";
const context = (role: "owner" | "admin" | "member" | "accountant" = "owner", closed = false) => ({
  ...ctxFor({ route, locale: "en", today: TODAY }),
  workspace: { ...DEMO_WORKSPACE, role, closed },
});
type Ctx = ReturnType<typeof context>;
type SettingsModel = ReturnType<typeof init>["model"];

const EMPTY: TaxProfileView = { profile: null, revision: 0, updatedAt: null };
const STORED: TaxProfile = {
  firstName: "Jana",
  lastName: "Nováková",
  officeCode: "451",
  defaultExpenseMode: "flat_60",
  spouse: { firstName: "Petr", lastName: "Novák", birthDate: IsoDate.make("1984-03-02") },
  children: [
    {
      id: "child-1",
      firstName: "Ema",
      lastName: "Nováková",
      birthDate: IsoDate.make("2020-05-01"),
    },
  ],
  years: {
    "2025": { spouseMonths: 12, children: { "child-1": { order: 1, months: 12 } } },
  },
};

const tax = (message: TaxProfileMessage) => Message.TaxProfile({ message });

const dispatch = (model: SettingsModel, ctx: Ctx, messages: ReadonlyArray<TaxProfileMessage>) =>
  Arr.reduce(messages, model, (current, message) => update(current, tax(message), ctx).model);

const render = (model: SettingsModel, ctx: Ctx) => {
  const fixture = Html.component({
    name: "TaxProfileFixture",
    model: Schema.Null,
    message: Message,
  }).make({
    init: () => null,
    update: () => null,
    view: (h) => renderActions(h, view(model, ctx, createSend(Symbol("test")))),
  });
  return Effect.runPromise(HtmlServer.renderToHtml(fixture, {})).then(({ html }) => html);
};

interface Write {
  readonly method: string;
  readonly ifMatch: string | null;
  readonly body: TaxProfile;
}

let restore: (() => void) | undefined;
afterEach(() => restore?.());

/** Serves GET with `current` and answers PUT with `respond`, recording each write. */
const decodeProfile = Schema.decodeUnknownOption(TaxProfile);

const serve = (current: TaxProfileView, respond: (body: TaxProfile) => Response) => {
  const writes: Array<Write> = [];
  const wire = mockWire(async (request) => {
    if (!Str.endsWith("/tax-profile")(new URL(request.url).pathname)) {
      return new Response(null, { status: 404 });
    }
    if (request.method === "GET") return Response.json(current);
    const body = Option.getOrNull(decodeProfile(await request.json()));
    if (body === null) return new Response(null, { status: 400 });
    writes.push({ method: request.method, ifMatch: request.headers.get("if-match"), body });
    return respond(body);
  });
  restore = () => wire.mockRestore();
  return writes;
};

const loaded = async (ctx: Ctx) => {
  const started = init(route, ctx);
  const reply = await run(started.commands?.[0]);
  return update(started.model, reply, ctx).model;
};

const saved = (body: TaxProfile, revision: number) =>
  Response.json({ profile: body, revision, updatedAt: "2026-11-26T10:00:00.000Z" });

describe("Settings → Tax profile", () => {
  test("creates the profile from an empty one with If-Match 0 and sends no empty fields", async () => {
    const ctx = context();
    const writes = serve(EMPTY, (body) => saved(body, 1));
    const model = dispatch(await loaded(ctx), ctx, [
      TaxProfileMessage.ChangedField({ field: "firstName", value: " Jana " }),
      TaxProfileMessage.ChangedField({ field: "lastName", value: "Nováková" }),
      TaxProfileMessage.ChangedField({ field: "birthNumber", value: "855101/1234" }),
      TaxProfileMessage.ChangedField({ field: "title", value: "   " }),
    ]);
    const saving = update(model, tax(TaxProfileMessage.Save()), ctx);
    expect(saving.model.taxProfile.saving).toBe(true);
    const reply = await run(saving.commands?.[0]);
    expect(writes).toEqual([
      {
        method: "PUT",
        ifMatch: entityTag(0),
        body: { firstName: "Jana", lastName: "Nováková", birthNumber: "8551011234" },
      },
    ]);
    const done = update(saving.model, reply, ctx).model;
    expect(Remote.dataOf(done.taxProfile.remote)?.revision).toBe(1);
    expect(done.taxProfile.saved).toBe(true);
    expect(await render(done, ctx)).toContain("Tax profile saved.");
  });

  test("an unrelated autosave preserves an incompatible legacy workplace until explicitly cleared", async () => {
    const ctx = context("admin");
    const profile = { officeCode: "452", workplaceCode: "3001" } as const;
    const writes = serve({ profile, revision: 1, updatedAt: null }, (body) => saved(body, 2));
    const model = await loaded(ctx);
    expect(await render(model, ctx)).toContain("3001");
    const edited = dispatch(model, ctx, [
      TaxProfileMessage.ChangedField({ field: "title", value: "Ing." }),
    ]);
    const saving = update(edited, tax(TaxProfileMessage.Blurred()), ctx);
    const reply = await run(saving.commands?.[0]);
    expect(writes[0]?.body).toEqual({ ...profile, title: "Ing." });
    const cleared = dispatch(update(saving.model, reply, ctx).model, ctx, [
      TaxProfileMessage.ChangedField({ field: "workplaceCode", value: "" }),
    ]);
    const clearing = update(cleared, tax(TaxProfileMessage.Blurred()), ctx);
    await run(clearing.commands?.[0]);
    expect(writes[1]?.body).toEqual({ officeCode: "452", title: "Ing." });
  });

  test("saves filing defaults on blur and clears the old territorial office when switching regions", async () => {
    const ctx = context("admin");
    const writes = serve({ profile: null, revision: 0, updatedAt: null }, (body) => saved(body, 1));
    const model = dispatch(await loaded(ctx), ctx, [
      TaxProfileMessage.ChangedField({ field: "officeCode", value: "451" }),
      TaxProfileMessage.ChangedField({ field: "workplaceCode", value: "2001" }),
      TaxProfileMessage.ChangedField({ field: "subjectType", value: "P" }),
    ]);
    expect(await render(model, ctx)).toContain("PRAHA 1 (2001)");
    const saving = update(model, tax(TaxProfileMessage.Blurred()), ctx);
    await run(saving.commands?.[0]);
    expect(writes[0]?.body).toEqual({ officeCode: "451", workplaceCode: "2001", subjectType: "P" });
    expect(
      dispatch(model, ctx, [TaxProfileMessage.ChangedField({ field: "officeCode", value: "452" })])
        .taxProfile.draft.fields.workplaceCode,
    ).toBe("");
  });

  test("loads a stored profile into the form and saves an edit with its revision", async () => {
    const ctx = context("admin");
    const writes = serve({ profile: STORED, revision: 3, updatedAt: null }, (body) =>
      saved(body, 4),
    );
    const model = await loaded(ctx);
    expect(model.taxProfile.draft.hasSpouse).toBe(true);
    expect(model.taxProfile.year).toBe("2025");
    const html = await render(model, ctx);
    expect(html).toContain("Petr");
    expect(html).toContain("Ema");
    expect(html).toContain('class="sticky top-[var(--kb-below-header)]');
    expect(html).toContain('data-autosave="Clean"');
    const edited = dispatch(model, ctx, [
      TaxProfileMessage.ChangedYear({ field: "giftsCzk", value: "2 500" }),
      TaxProfileMessage.ToggledMortgagePre2021({ value: true }),
      TaxProfileMessage.ChangedYear({ field: "taxAdvancesCzk", value: "12000" }),
    ]);
    const saving = update(edited, tax(TaxProfileMessage.Save()), ctx);
    expect(saving.commands).toHaveLength(1);
    const reply = await run(saving.commands?.[0]);
    expect(reply._tag).toBe("TaxProfile");
    expect(writes.at(-1)?.ifMatch).toBe(entityTag(3));
    expect(writes.at(-1)?.body).toEqual({
      ...STORED,
      years: {
        "2025": {
          spouseMonths: 12,
          children: { "child-1": { order: 1, months: 12 } },
          deductions: { giftsCzk: 2500, mortgagePre2021: true },
          advances: { taxAdvancesCzk: 12000 },
        },
      },
    });
  });

  test("adds and removes children and drops a removed child's months in every year", () => {
    const ctx = context();
    const start = { ...init(route, ctx).model };
    const model = dispatch(
      { ...start, taxProfile: { ...start.taxProfile, draft: draftOf(STORED) } },
      ctx,
      [
        TaxProfileMessage.AddedChild(),
        TaxProfileMessage.ChangedChild({ id: "child-2", field: "firstName", value: "Adam" }),
        TaxProfileMessage.ChangedChild({ id: "child-2", field: "lastName", value: "Novák" }),
        TaxProfileMessage.ChangedChild({
          id: "child-2",
          field: "birthNumber",
          value: "2201011234",
        }),
        TaxProfileMessage.ChangedChildOrder({ id: "child-2", order: 2 }),
        TaxProfileMessage.ChangedChildMonths({ id: "child-2", field: "months", value: "6" }),
        TaxProfileMessage.ChangedChildMonths({ id: "child-2", field: "ztppMonths", value: "2" }),
        TaxProfileMessage.SelectedYear({ year: "2024" }),
        TaxProfileMessage.ChangedChildMonths({ id: "child-1", field: "months", value: "12" }),
        TaxProfileMessage.RemovedChild({ id: "child-1" }),
      ],
    );
    const draft = model.taxProfile.draft;
    expect(Arr.map(draft.children, (child) => child.id)).toEqual(["child-2"]);
    const candidate: unknown = candidateOf(draft);
    expect(candidate).toEqual({
      firstName: "Jana",
      lastName: "Nováková",
      officeCode: "451",
      defaultExpenseMode: "flat_60",
      spouse: { firstName: "Petr", lastName: "Novák", birthDate: "1984-03-02" },
      children: [
        {
          id: "child-2",
          firstName: "Adam",
          lastName: "Novák",
          birthNumber: "2201011234",
        },
      ],
      years: {
        "2025": {
          spouseMonths: 12,
          children: { "child-2": { order: 2, months: 6, ztppMonths: 2 } },
        },
      },
    });
    expect(payloadOf(draft).pipe(Option.isSome)).toBe(true);
    const next = dispatch(model, ctx, [TaxProfileMessage.AddedChild()]);
    expect(Arr.map(next.taxProfile.draft.children, (child) => child.id)).toEqual([
      "child-2",
      "child-1",
    ]);
  });

  test("leaves out the spouse months without a spouse and pension months without a pension", () => {
    const draft = draftOf({
      years: { "2025": { spouseMonths: 4, disabilityMonths: 3, activityMonths: 12 } },
    });
    expect(candidateOf(draft)).toEqual({ years: { "2025": { activityMonths: 12 } } });
    expect(candidateOf(draftOf(null))).toEqual({});
  });

  test("a Save the hints refuse sends nothing, shows the hints and opens the year they are in", async () => {
    const ctx = context();
    serve(EMPTY, () => new Response(null, { status: 500 }));
    const model = dispatch(await loaded(ctx), ctx, [
      TaxProfileMessage.ToggledSpouse({ enabled: true }),
      TaxProfileMessage.ChangedSpouse({ field: "firstName", value: "Petr" }),
      TaxProfileMessage.ChangedSpouse({ field: "lastName", value: "Novák" }),
      TaxProfileMessage.SelectedYear({ year: "2024" }),
      TaxProfileMessage.ChangedYear({ field: "spouseMonths", value: "3" }),
      TaxProfileMessage.ChangedYear({ field: "spouseZtppMonths", value: "5" }),
      TaxProfileMessage.SelectedYear({ year: "2026" }),
    ]);
    expect(Arr.map(hintsOf(model.taxProfile.draft, TODAY), (hint) => hint.path)).toEqual([
      "spouse.birthDate",
      "years.2024.spouseZtppMonths",
    ]);
    const refused = update(model, tax(TaxProfileMessage.Save()), ctx);
    expect(refused.commands).toEqual([]);
    expect(refused.model.taxProfile.showErrors).toBe(true);
    const html = await render(refused.model, ctx);
    expect(html).toContain("Fix the highlighted fields before saving.");
    expect(html).toContain("Enter the birth number, or the date of birth when none was assigned.");
    const future = dispatch(refused.model, ctx, [
      TaxProfileMessage.ChangedSpouse({ field: "birthDate", value: "2027-01-01" }),
    ]);
    expect(hintsOf(future.taxProfile.draft, TODAY)[0]).toEqual({
      path: "spouse.birthDate",
      hint: "futureDate",
    });
  });

  test("shows a 412 conflict with a reload and an Invalid issue under its field", async () => {
    const ctx = context();
    let reply: Response = Response.json(
      { _tag: "PreconditionFailed", currentRevision: 7 },
      { status: 412 },
    );
    serve({ profile: STORED, revision: 6, updatedAt: null }, () => reply);
    const model = dispatch(await loaded(ctx), ctx, [
      TaxProfileMessage.ChangedField({ field: "firstName", value: "Jana" }),
    ]);
    const conflict = update(model, tax(TaxProfileMessage.Save()), ctx);
    const failedConflict = update(conflict.model, await run(conflict.commands?.[0]), ctx).model;
    expect(failedConflict.taxProfile.saving).toBe(false);
    expect(failedConflict.taxProfile.failure?.staleRevision).toBe(true);
    expect(await render(failedConflict, ctx)).toContain(">Reload<");
    const reloading = update(failedConflict, tax(TaxProfileMessage.Reload()), ctx);
    expect(reloading.commands).toHaveLength(1);

    reply = Response.json(
      {
        _tag: "Invalid",
        issues: [{ path: ["years", "2025", "spouseZtppMonths"], code: "request.malformed" }],
      },
      { status: 422 },
    );
    const invalid = update(model, tax(TaxProfileMessage.Save()), ctx);
    const failedInvalid = update(invalid.model, await run(invalid.commands?.[0]), ctx).model;
    expect(failedInvalid.taxProfile.failure?.issues[0]?.path).toBe("years.2025.spouseZtppMonths");
    expect(await render(failedInvalid, ctx)).toContain(
      'id="kb-tax-profile-years-2025-spouseZtppMonths-error"',
    );
  });

  test("members and accountants neither load nor edit the profile", async () => {
    const htmls = await Promise.all(
      Arr.map(["member", "accountant"] as const, (role) => {
        const ctx = context(role);
        const started = init(route, ctx);
        expect(started.commands ?? []).toEqual([]);
        const edited = update(
          started.model,
          tax(TaxProfileMessage.ChangedField({ field: "firstName", value: "X" })),
          ctx,
        );
        expect(edited.model.taxProfile.draft.fields.firstName).toBe("");
        return render(started.model, ctx);
      }),
    );
    for (const html of htmls) {
      expect(html).toContain("Only owners and admins can view and edit the tax profile.");
    }
  });

  test("a closed workspace shows the profile read-only", async () => {
    const ctx = context("owner", true);
    serve(
      { profile: STORED, revision: 2, updatedAt: null },
      () => new Response(null, { status: 500 }),
    );
    const model = await loaded(ctx);
    const blocked = update(model, tax(TaxProfileMessage.Save()), ctx);
    expect(blocked.commands ?? []).toEqual([]);
    expect(blocked.model.taxProfile.saving).toBe(false);
    const html = await render(model, ctx);
    expect(html).not.toContain('data-testid="autosave-status"');
    expect(html).toContain('id="kb-tax-profile-firstName"');
    expect(html).toContain("disabled");
  });

  test("autosave settles to Saved on blur, does not resend on subsequent blur, and flushes trailing edits", async () => {
    const ctx = context();
    const writes = serve(EMPTY, (body) => saved(body, writes.length));
    const edited = dispatch(await loaded(ctx), ctx, [
      TaxProfileMessage.ChangedField({ field: "firstName", value: "Jana" }),
    ]);
    expect(edited.taxProfile.autosave.status._tag).toBe("Dirty");

    const saving = update(edited, tax(TaxProfileMessage.Blurred()), ctx);
    expect(saving.model.taxProfile.autosave.status._tag).toBe("Saving");
    expect(saving.commands).toHaveLength(1);

    // Edit and blur while first save is in flight
    const trailing = dispatch(saving.model, ctx, [
      TaxProfileMessage.ChangedField({ field: "lastName", value: "Nováková" }),
      TaxProfileMessage.Blurred(),
    ]);
    expect(trailing.taxProfile.autosave.status._tag).toBe("Saving");

    // First save settles -> immediately triggers follow-up save with trailing edit
    const firstReply = await run(saving.commands?.[0]);
    const followUp = update(trailing, firstReply, ctx);
    expect(followUp.model.taxProfile.autosave.status._tag).toBe("Saving");
    expect(followUp.model.taxProfile.draft.fields.lastName).toBe("Nováková");
    expect(followUp.commands).toHaveLength(1);

    // Follow-up save settles -> Saved; subsequent blur does not resend
    const secondReply = await run(followUp.commands?.[0]);
    const done = update(followUp.model, secondReply, ctx).model;
    expect(done.taxProfile.autosave.status._tag).toBe("Saved");
    expect(writes).toHaveLength(2);
    expect(writes[1]?.body).toEqual({ firstName: "Jana", lastName: "Nováková" });

    const secondBlur = update(done, tax(TaxProfileMessage.Blurred()), ctx);
    expect(secondBlur.commands ?? []).toEqual([]);
    expect(secondBlur.model.taxProfile.autosave.status._tag).toBe("Saved");
  });

  test("a failed load offers a retry", async () => {
    const ctx = context();
    const wire = mockWire(() =>
      Response.json({ _tag: "Unavailable", dependency: "database" }, { status: 503 }),
    );
    restore = () => wire.mockRestore();
    const failed = await loaded(ctx);
    expect(failed.taxProfile.remote._tag).toBe("Failed");
    expect(await render(failed, ctx)).toContain(">Try again<");
    expect(update(failed, tax(TaxProfileMessage.Reload()), ctx).commands).toHaveLength(1);
  });

  test("the order and the disability are facts of one tax year, not of the profile", () => {
    const ctx = context();
    const start = init(route, ctx).model;
    const model = dispatch(
      { ...start, taxProfile: { ...start.taxProfile, draft: draftOf(STORED) } },
      ctx,
      [
        TaxProfileMessage.ChangedDisability({ disability: "degree_3" }),
        TaxProfileMessage.ChangedChildOrder({ id: "child-1", order: 3 }),
        TaxProfileMessage.ChangedChildMonths({ id: "child-1", field: "months", value: "0" }),
        TaxProfileMessage.SelectedYear({ year: "2024" }),
        TaxProfileMessage.ChangedDisability({ disability: "degree_1_2" }),
      ],
    );
    const candidate: unknown = candidateOf(model.taxProfile.draft);
    expect(candidate).toEqual({
      firstName: "Jana",
      lastName: "Nováková",
      officeCode: "451",
      defaultExpenseMode: "flat_60",
      spouse: { firstName: "Petr", lastName: "Novák", birthDate: "1984-03-02" },
      children: [
        { id: "child-1", firstName: "Ema", lastName: "Nováková", birthDate: "2020-05-01" },
      ],
      years: {
        "2024": { disability: "degree_1_2" },
        "2025": {
          spouseMonths: 12,
          disability: "degree_3",
          children: { "child-1": { order: 3, months: 0 } },
        },
      },
    });
  });

  test("a child's year entry needs its months once it exists; the cap is a hint on the child that goes over", () => {
    const ctx = context();
    const start = init(route, ctx).model;
    const model = dispatch(
      {
        ...start,
        taxProfile: {
          ...start.taxProfile,
          draft: draftOf({
            ...STORED,
            children: [
              ...(STORED.children ?? []),
              {
                id: "child-2",
                firstName: "Adam",
                lastName: "Novák",
                birthDate: IsoDate.make("2021-02-02"),
              },
            ],
          }),
        },
      },
      ctx,
      [
        TaxProfileMessage.ChangedChildMonths({ id: "child-1", field: "months", value: "7" }),
        TaxProfileMessage.ChangedChildOrder({ id: "child-2", order: 1 }),
      ],
    );
    // An entry with no months yet is required; it adds nothing to the cap until it has months.
    expect(
      Arr.map(hintsOf(model.taxProfile.draft, TODAY), (hint) => [hint.path, hint.hint]),
    ).toEqual([["years.2025.children.child-2.months", "required"]]);
    const capped = dispatch(model, ctx, [
      TaxProfileMessage.ChangedChildMonths({ id: "child-2", field: "months", value: "6" }),
    ]);
    expect(Arr.map(hintsOf(capped.taxProfile.draft, TODAY), (hint) => hint.hint)).toEqual([
      "orderMonthsAbove",
    ]);
  });
});
