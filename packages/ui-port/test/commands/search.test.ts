import { afterAll, describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Str from "effect/String";

import {
  buildIndex,
  type Entry,
  emptyView,
  type Group,
  matches,
  paletteIndex,
  parseQuery,
  recentsKey,
  releaseSearchCaches,
  rememberRecent,
  type Section,
  searchPalette,
  toRanges,
} from "../../src/commands";
import { workspaceContext } from "./support";

afterAll(releaseSearchCaches);

const entry = (key: string, title: string, extra: Partial<Entry<string>> = {}): Entry<string> => ({
  key,
  section: "contacts",
  title,
  alt: "",
  detail: "",
  keywords: "",
  quick: false,
  context: false,
  value: key,
  ...extra,
});

const keys = <A>(groups: ReadonlyArray<Group<A, string>>) =>
  Arr.flatMap(groups, (group) => Arr.map(group.hits, (hit) => hit.entry.key));

const top = (query: string, entries: ReadonlyArray<Entry<string>>) =>
  matches(buildIndex(entries), parseQuery(query), []);

describe("Czech text", () => {
  const people = [entry("a", "Řezník s.r.o."), entry("b", "Rychlý servis"), entry("c", "Acme")];

  test("diacritics fold one to one: rez, REZ and řez all find Řezník, highlighted in place", () => {
    for (const query of ["rez", "REZ", "řez", "Řez"]) {
      const [hit] = top(query, people);
      expect(hit?.entry.title).toBe("Řezník s.r.o.");
      expect(hit?.title).toEqual([{ start: 0, end: 3 }]);
    }
  });

  test("decomposed (NFD) input is normalized, so ranges index the displayed NFC title", () => {
    const decomposed = Str.normalize("NFD")("Řezník s.r.o.");
    const [hit] = top(Str.normalize("NFD")("reznik"), [entry("a", decomposed)]);
    expect(hit?.entry.title).toBe("Řezník s.r.o.");
    expect(hit?.entry.title.length).toBe(13);
    expect(hit?.title).toEqual([{ start: 0, end: 6 }]);
  });

  test("acronyms match word starts", () => {
    const [hit] = top("vd", [entry("x", "Přejít na doklady"), entry("y", "Vystavit doklad")]);
    expect(hit?.entry.key).toBe("y");
    expect(hit?.title).toEqual([
      { start: 0, end: 1 },
      { start: 9, end: 10 },
    ]);
  });

  test("detail matches rank below title matches and report their own ranges", () => {
    const hits = top("acme", [
      entry("doc", "2026-001", { detail: "Acme · 2026-12-01" }),
      entry("c", "Acme"),
    ]);
    expect(Arr.map(hits, (hit) => hit.entry.key)).toEqual(["c", "doc"]);
    expect(hits[1]?.detail).toEqual([{ start: 0, end: 4 }]);
    expect(hits[1]?.title).toEqual([]);
  });

  test("unrelated text matches nothing", () => {
    expect(top("xyz", people)).toEqual([]);
  });
});

describe("bilingual commands", () => {
  const index = (locale: "cs" | "en" | "pl" | "sk" | "uk" | "vi") =>
    paletteIndex({ context: workspaceContext({ locale }), snapshot: null, workspaces: [] });

  test("an English UI finds commands by their Czech words", () => {
    const [hit] = matches(index("en"), parseQuery("nová faktura"), []);
    expect(hit?.entry.key).toBe("cmd:document.newInvoice");
    expect(hit?.entry.title).toBe("New invoice");
  });

  test("a Czech UI finds commands by their English words and shows Czech titles", () => {
    const [hit] = matches(index("cs"), parseQuery("new invoice"), []);
    expect(hit?.entry.key).toBe("cmd:document.newInvoice");
    expect(hit?.entry.title).toBe("Nová faktura");
  });

  test("Polish, Slovak, Ukrainian and Vietnamese UIs match native titles plus English and Czech fallbacks", () => {
    for (const [locale, nativeQuery, expectedTitle] of [
      ["pl", "nowa faktura", "Nowa faktura"],
      ["sk", "nová faktúra", "Nová faktúra"],
      ["uk", "новий рахунок", "Новий рахунок-фактура"],
      ["vi", "hóa đơn mới", "Hóa đơn mới"],
    ] as const) {
      const idx = index(locale);
      expect(matches(idx, parseQuery(nativeQuery), [])[0]?.entry).toMatchObject({
        key: "cmd:document.newInvoice",
        title: expectedTitle,
      });
      expect(matches(idx, parseQuery("new invoice"), [])[0]?.entry).toMatchObject({
        key: "cmd:document.newInvoice",
        title: expectedTitle,
      });
      expect(matches(idx, parseQuery("nová faktura"), [])[0]?.entry).toMatchObject({
        key: "cmd:document.newInvoice",
        title: expectedTitle,
      });
    }
  });

  test("keywords find commands in either language (dph → VAT summary)", () => {
    const hits = matches(index("en"), parseQuery("dph"), []);
    expect(Arr.map(hits, (hit) => hit.entry.key)).toContain("cmd:report.vatSummary");
  });

  test("Czech acronyms: nf finds Nová faktura", () => {
    const [hit] = matches(index("cs"), parseQuery("nf"), []);
    expect(hit?.entry.key).toBe("cmd:document.newInvoice");
  });
});

describe("prefix filters", () => {
  test("parseQuery reads the prefix and trims", () => {
    expect(parseQuery("  > vystavit ")).toEqual({ scope: "actions", text: "vystavit" });
    expect(parseQuery("@acme")).toEqual({ scope: "contacts", text: "acme" });
    expect(parseQuery("#2026")).toEqual({ scope: "documents", text: "2026" });
    expect(parseQuery("/doklady")).toEqual({ scope: "navigate", text: "doklady" });
    expect(parseQuery("acme")).toEqual({ scope: "all", text: "acme" });
  });

  test("a prefix limits matches to its section", () => {
    const index = buildIndex([
      entry("contact", "Doklady s.r.o.", { section: "contacts" }),
      entry("page", "Přejít na doklady", { section: "navigate" }),
      entry("doc", "Doklad 2026-001", { section: "documents" }),
    ]);
    const options = { recents: [], limit: 0 };
    expect(keys(searchPalette(index, "/doklady", options))).toEqual(["page"]);
    expect(keys(searchPalette(index, "@doklady", options))).toEqual(["contact"]);
    expect(keys(searchPalette(index, "#doklad", options))).toEqual(["doc"]);
    expect(keys(searchPalette(index, "@", options))).toEqual(["contact"]);
  });
});

describe("ranking", () => {
  test("context and recency lift equal matches; groups follow their best hit", () => {
    const index = buildIndex([
      entry("a", "Faktura A", { section: "documents" }),
      entry("b", "Faktura B", { section: "documents" }),
      entry("c", "Faktura C", { section: "actions", context: true }),
    ]);
    const groups = searchPalette(index, "faktura", {
      recents: [{ key: "b", at: 2 }],
      limit: 0,
    });
    const sections: ReadonlyArray<Section | string> = Arr.map(groups, (group) => group.section);
    expect(sections).toEqual(["actions", "documents"]);
    expect(keys(groups)).toEqual(["c", "b", "a"]);
  });

  test("the empty query lists context, then recents, quick actions and Workspaces, each once", () => {
    const index = buildIndex([
      entry("ctx", "Na stránce", { context: true, quick: true }),
      entry("old", "Starý"),
      entry("new", "Nový"),
      entry("quick", "Rychlá", { quick: true }),
      entry("ws", "Přepnout na Beta", { section: "workspaces" }),
    ]);
    const groups = searchPalette(index, "  ", {
      recents: [
        { key: "new", at: 3 },
        { key: "ctx", at: 2 },
        { key: "old", at: 1 },
        { key: "gone", at: 0 },
      ],
      limit: 0,
    });
    expect(
      Arr.map(groups, (group) => [group.section, Arr.map(group.hits, (h) => h.entry.key)]),
    ).toEqual([
      ["context", ["ctx"]],
      ["recent", ["new", "old"]],
      ["quick", ["quick"]],
      ["workspaces", ["ws"]],
    ]);
  });

  test("limit caps each group", () => {
    const index = buildIndex(Arr.map(["a", "b", "c"], (k) => entry(k, `Faktura ${k}`)));
    const groups = searchPalette(index, "faktura", { recents: [], limit: 2 });
    expect(keys(groups)).toHaveLength(2);
  });
});

describe("multi-word queries and the empty view", () => {
  test("every word must match; one field holding the phrase outranks words split across fields", () => {
    const entries = [
      entry("split", "Faktura", { detail: "Nová s.r.o." }),
      entry("whole", "Nová faktura"),
      entry("half", "Faktura"),
    ];
    const hits = top("nová faktura", entries);
    expect(Arr.map(hits, (hit) => hit.entry.key)).toEqual(["whole", "split"]);
  });

  test("the limit trims each group before marking entries shown, so trimmed ones reappear later", () => {
    const entries = Arr.map(["a", "b", "c"], (k) => entry(k, k, { context: true, quick: true }));
    const groups = emptyView(buildIndex(entries), { recents: [{ key: "c", at: 1 }], limit: 1 });
    expect(Arr.map(groups, (group) => [group.section, keys([group])])).toEqual([
      ["context", ["a"]],
      ["recent", ["c"]],
      ["quick", ["b"]],
    ]);
  });
});

describe("recents and ranges", () => {
  test("rememberRecent moves a key to the front without duplicates and keeps twelve", () => {
    const many = Arr.map(Arr.range(1, 12), (n) => ({ key: `k${n}`, at: n }));
    const next = rememberRecent(many, "k5", 99);
    expect(next[0]).toEqual({ key: "k5", at: 99 });
    expect(next).toHaveLength(12);
    expect(Arr.filter(next, (recent) => recent.key === "k5")).toHaveLength(1);
    expect(rememberRecent(many, "new", 100)).toHaveLength(12);
  });

  test("recents are kept per Workspace", () => {
    expect(recentsKey(null)).toBe("palette.recents.account");
    expect(recentsKey("ws-1")).toBe("palette.recents.ws-1");
  });

  test("toRanges folds consecutive indexes", () => {
    expect(toRanges([5, 0, 1, 2, 7, 6])).toEqual([
      { start: 0, end: 3 },
      { start: 5, end: 8 },
    ]);
    expect(toRanges([])).toEqual([]);
  });
});
