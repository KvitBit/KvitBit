import { describe, expect, test } from "bun:test";
import { documentRowTitle, documentSingleLineTitle } from "../../src/format";

describe("documentRowTitle", () => {
  test("uses contact name as title and date + number as atomic meta segments", () => {
    expect(
      documentRowTitle({
        contactName: "GoodData s.r.o.",
        number: "2026-0001",
        date: "1 Dec 2026",
      }),
    ).toEqual({
      title: "GoodData s.r.o.",
      meta: ["1 Dec 2026", "2026-0001"],
    });
  });

  test("places extraMeta between primary date and document number", () => {
    expect(
      documentRowTitle({
        contactName: "GoodData s.r.o.",
        number: "2026-0001",
        date: "1 Dec 2026",
        extraMeta: ["Due 15 Dec 2026"],
      }),
    ).toEqual({
      title: "GoodData s.r.o.",
      meta: ["1 Dec 2026", "Due 15 Dec 2026", "2026-0001"],
    });
  });

  test("handles drafts without duplicating fallbackLabel into meta", () => {
    expect(
      documentRowTitle({
        contactName: "GoodData s.r.o.",
        number: null,
        date: "1 Dec 2026",
        fallbackLabel: "Invoice",
      }),
    ).toEqual({
      title: "GoodData s.r.o.",
      meta: ["1 Dec 2026"],
    });

    expect(
      documentRowTitle({
        contactName: "",
        number: null,
        date: "1 Dec 2026",
        draftLabel: "Draft",
      }),
    ).toEqual({
      title: "Draft",
      meta: ["1 Dec 2026"],
    });
  });

  test("falls back to number when contact name is blank and avoids repeating it in meta", () => {
    expect(
      documentRowTitle({
        contactName: "   ",
        number: "2026-0001",
        date: "1 Dec 2026",
      }),
    ).toEqual({
      title: "2026-0001",
      meta: ["1 Dec 2026"],
    });
  });

  test("promotes date to title when omitContact is true", () => {
    expect(
      documentRowTitle({
        contactName: "GoodData s.r.o.",
        number: "2026-0001",
        date: "1 Dec 2026",
        omitContact: true,
      }),
    ).toEqual({
      title: "1 Dec 2026",
      meta: ["2026-0001"],
    });

    expect(
      documentRowTitle({
        contactName: "GoodData s.r.o.",
        number: null,
        date: "1 Dec 2026",
        draftLabel: "Draft",
        omitContact: true,
      }),
    ).toEqual({
      title: "1 Dec 2026",
      meta: ["Draft"],
    });
  });
});

describe("documentSingleLineTitle", () => {
  test("joins contact name and reference number with a middot", () => {
    expect(
      documentSingleLineTitle({
        contactName: "GoodData s.r.o.",
        number: "2026-0001",
        draftLabel: "Draft",
      }),
    ).toBe("GoodData s.r.o. · 2026-0001");
  });

  test("falls back cleanly for drafts and missing contacts", () => {
    expect(
      documentSingleLineTitle({
        contactName: "GoodData s.r.o.",
        number: null,
        draftLabel: "Draft",
      }),
    ).toBe("GoodData s.r.o. · Draft");

    expect(
      documentSingleLineTitle({
        contactName: null,
        number: "2026-0001",
        draftLabel: "Draft",
      }),
    ).toBe("2026-0001");

    expect(
      documentSingleLineTitle({
        contactName: "",
        number: null,
        draftLabel: "Draft",
      }),
    ).toBe("Draft");
  });
});
