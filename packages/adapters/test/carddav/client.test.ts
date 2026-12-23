import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Str from "effect/String";
import { type BookConnection, type CarddavError, makeCarddavClient } from "../../src/carddav";
import { syntheticUid } from "../../src/carddav/cards";
import { outcome, type Seen, startServer, testPolicy } from "./harness";

const vcard = (uid: string | null, fn: string, email = `${Str.toLowerCase(fn)}@example.com`) =>
  Arr.join(
    [
      "BEGIN:VCARD",
      "VERSION:3.0",
      ...(uid === null ? [] : [`UID:${uid}`]),
      `FN:${fn}`,
      "ORG:Acme s.r.o.",
      `EMAIL:${email}`,
      "ADR:;;Main 1;Praha;;11000;CZ",
      "X-KVITBIT-ICO:12345678",
      "END:VCARD",
      "",
    ],
    "\r\n",
  );

interface Card {
  readonly etag: string;
  readonly text: string;
}
interface ServerState {
  cards: Map<string, Card>;
  status: number | null;
  doctype: boolean;
  delayMs: number;
}
const VCF_ETAG = '"v1"';
const HREF = /<d:href>([^<]+)<\/d:href>/g;
const state: ServerState = { cards: new Map(), status: null, doctype: false, delayMs: 0 };

const multistatus = (body: string) =>
  new Response(
    `${state.doctype ? '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>' : ""}<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav">${body}</d:multistatus>`,
    { status: 207, headers: { "content-type": "application/xml" } },
  );

const ok = (inner: string) =>
  `<d:propstat><d:prop>${inner}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>`;

const davResponse = (href: string, inner: string) =>
  `<d:response><d:href>${href}</d:href>${inner}</d:response>`;

const propfind = () => {
  const members = Arr.map(Arr.fromIterable(state.cards), ([href, card]) =>
    davResponse(href, ok(`<d:resourcetype/><d:getetag>${card.etag}</d:getetag>`)),
  );
  const self = davResponse(
    "/book/",
    ok("<d:resourcetype><d:collection/><card:addressbook/></d:resourcetype>"),
  );
  return multistatus(self + Arr.join(members, ""));
};

const multigetItem = (href: string) => {
  const card = state.cards.get(href);
  return card === undefined
    ? davResponse(href, "<d:status>HTTP/1.1 404 Not Found</d:status>")
    : davResponse(
        href,
        ok(
          `<d:getetag>${card.etag}</d:getetag><card:address-data><![CDATA[${card.text}]]></card:address-data>`,
        ),
      );
};

const report = (body: string) => {
  const hrefs = Arr.map(Arr.fromIterable(Str.matchAll(HREF)(body)), (m) => m[1] ?? "");
  return multistatus(Arr.join(Arr.map(hrefs, multigetItem), ""));
};

const getFile = (entry: Seen) => {
  if (entry.ifNoneMatch === VCF_ETAG) return new Response(null, { status: 304 });
  const all = Arr.join(
    Arr.map(Arr.fromIterable(state.cards.values()), (card) => card.text),
    "",
  );
  return new Response(all, { headers: { etag: VCF_ETAG } });
};

const getCard = (entry: Seen) => {
  const card = state.cards.get(entry.path);
  if (card === undefined)
    return new Response("gone", { status: Str.endsWith("gone.vcf")(entry.path) ? 410 : 404 });
  if (entry.ifNoneMatch === card.etag) return new Response(null, { status: 304 });
  return new Response(card.text, { headers: { etag: card.etag } });
};

const route = (entry: Seen): Response => {
  if (state.status !== null) return new Response("nope", { status: state.status });
  if (entry.method === "PROPFIND") return propfind();
  if (entry.method === "REPORT") return report(entry.body);
  if (entry.path === "/book/moved.vcf") {
    return new Response(null, {
      status: 302,
      headers: { location: `https://other.test:${port}/nope.vcf` },
    });
  }
  return entry.path === "/all.vcf" ? getFile(entry) : getCard(entry);
};

const { server, seen, port } = startServer((entry) =>
  Effect.sleep(state.delayMs).pipe(Effect.as(route(entry))),
);
afterAll(() => server.stop(true));

const table = { "carddav.test": ["127.0.0.1"], "other.test": ["127.0.0.1"] };
const clock = { now: 1_000_000 };
const makeClient = (limits = {}) =>
  makeCarddavClient({
    appOrigin: "https://app.kvitbit.test",
    policy: testPolicy({ port, table }).policy,
    limits,
    now: () => clock.now,
  });

const book = (kind: BookConnection["kind"] = "carddav"): BookConnection => ({
  kind,
  url:
    kind === "carddav"
      ? `https://carddav.test:${port}/book/`
      : `https://carddav.test:${port}/all.vcf`,
  basic: { username: "alice", password: Redacted.make("s3cret") },
  timeout: "interactive",
});

const value = <A>(effect: Effect.Effect<A, CarddavError>) => Effect.runPromise(effect);

/** `unavailable:<reason>`, `refused:<detail>` or "success". */
const failure = async (effect: Effect.Effect<unknown, CarddavError>) => {
  const text = await outcome(effect);
  if (Str.startsWith("CarddavUnavailable ")(text)) return `unavailable:${Str.split(text, " ")[1]}`;
  return Str.startsWith("CarddavRefused ")(text) ? `refused:${Str.slice(15)(text)}` : text;
};

beforeEach(() => {
  state.cards = new Map([
    ["/book/a.vcf", { etag: '"a1"', text: vcard("uid-a", "Alice") }],
    ["/book/b.vcf", { etag: '"b1"', text: vcard(null, "Bob") }],
  ]);
  state.status = null;
  state.doctype = false;
  state.delayMs = 0;
  seen.length = 0;
});

describe("CardDAV list", () => {
  test("PROPFIND then multiget of every href, with Basic auth and decoded cards", async () => {
    const cards = await value(makeClient().list("ws", "b1", book()));
    expect(Arr.map(seen, (s) => s.method)).toEqual(["PROPFIND", "REPORT"]);
    expect(seen[0]?.authorization).toBe(`Basic ${btoa("alice:s3cret")}`);
    const alice = Option.getOrUndefined(Arr.findFirst(cards, (c) => c.uid === "uid-a"));
    expect(alice).toMatchObject({
      fn: "Alice",
      org: "Acme s.r.o.",
      etag: '"a1"',
      ico: "12345678",
      uidSynthetic: false,
    });
    expect(alice?.address).toEqual({
      street: "Main 1",
      city: "Praha",
      postalCode: "11000",
      country: "CZ",
    });
    const bob = Option.getOrUndefined(Arr.findFirst(cards, (c) => c.fn === "Bob"));
    expect(bob?.uidSynthetic).toBe(true);
    expect(bob?.uid).toBe(
      syntheticUid({ fn: "Bob", email: "bob@example.com", org: "Acme s.r.o." }),
    );
  });

  test("serves the index within the TTL and multigets only changed hrefs after it", async () => {
    const client = makeClient();
    await value(client.list("ws", "b1", book()));
    seen.length = 0;
    await value(client.list("ws", "b1", book()));
    expect(seen).toHaveLength(0);
    clock.now += 2 * 60 * 1000;
    state.cards.set("/book/a.vcf", { etag: '"a2"', text: vcard("uid-a", "Alicia") });
    state.cards.delete("/book/b.vcf");
    const cards = await value(client.list("ws", "b1", book()));
    expect(seen[1]?.body).toContain("/book/a.vcf");
    expect(seen[1]?.body).not.toContain("/book/b.vcf");
    expect(Arr.map(cards, (c) => c.fn)).toEqual(["Alicia"]);
  });

  test("a book over the per-book byte cap is refused as too_large", async () => {
    expect(await failure(makeClient({ perBookBytes: 100 }).list("ws", "b1", book()))).toBe(
      "unavailable:too_large",
    );
  });

  test("the global cap evicts the least recently used book", async () => {
    const client = makeClient({ globalBytes: 600 });
    await value(client.list("ws", "one", book()));
    await value(client.list("ws", "two", book()));
    seen.length = 0;
    await value(client.list("ws", "one", book()));
    expect(Arr.map(seen, (s) => s.method)).toEqual(["PROPFIND", "REPORT"]);
  });

  test("XML with a DTD is rejected as malformed", async () => {
    state.doctype = true;
    expect(await failure(makeClient().list("ws", "b1", book()))).toBe("unavailable:malformed");
  });

  test.each([
    [401, "unavailable:credentials"],
    [403, "unavailable:credentials"],
    [500, "unavailable:server"],
    [503, "unavailable:server"],
  ])("status %d maps to %s", async (status, expected) => {
    state.status = status;
    expect(await failure(makeClient().list("ws", "b1", book()))).toBe(expected);
    expect(await failure(makeClient().probe(book()))).toBe(expected);
  });

  test("a response over the body limit is too_large", async () => {
    const client = makeCarddavClient({
      appOrigin: "https://app.kvitbit.test",
      policy: { ...testPolicy({ port, table }).policy, maxBytes: 64 },
    });
    expect(await failure(client.list("ws", "b1", book()))).toBe("unavailable:too_large");
  });

  test(
    "a slow server times out after the interactive budget",
    async () => {
      state.delayMs = 5_500;
      expect(await failure(makeClient().probe(book()))).toBe("unavailable:timeout");
    },
    { timeout: 10_000 },
  );
});

describe("fetchCard", () => {
  test("200 Fresh, 304 NotModified, 404 and 410 Missing", async () => {
    const client = makeClient();
    const fresh = await value(
      client.fetchCard(book(), { href: "/book/a.vcf", uid: "uid-a", etag: null }),
    );
    expect(fresh).toMatchObject({ _tag: "Fresh", card: { uid: "uid-a", etag: '"a1"' } });
    expect(
      await value(client.fetchCard(book(), { href: "/book/a.vcf", uid: "uid-a", etag: '"a1"' })),
    ).toEqual({
      _tag: "NotModified",
    });
    expect(seen.at(-1)?.ifNoneMatch).toBe('"a1"');
    expect(
      await value(client.fetchCard(book(), { href: "/book/x.vcf", uid: "x", etag: null })),
    ).toEqual({
      _tag: "Missing",
    });
    expect(
      await value(client.fetchCard(book(), { href: "/book/gone.vcf", uid: "x", etag: null })),
    ).toEqual({
      _tag: "Missing",
    });
  });

  test("a .vcf URL picks the card by uid and 304s on the file ETag", async () => {
    const client = makeClient();
    const file = book("vcf_url");
    const bobUid = syntheticUid({ fn: "Bob", email: "bob@example.com", org: "Acme s.r.o." });
    const fresh = await value(client.fetchCard(file, { href: file.url, uid: bobUid, etag: null }));
    expect(fresh).toMatchObject({ _tag: "Fresh", card: { fn: "Bob" } });
    expect(
      await value(client.fetchCard(file, { href: file.url, uid: "nobody", etag: null })),
    ).toEqual({
      _tag: "Missing",
    });
    expect(
      await value(client.fetchCard(file, { href: file.url, uid: bobUid, etag: '"v1"' })),
    ).toEqual({
      _tag: "NotModified",
    });
  });
});

describe(".vcf URL list", () => {
  test("conditional GET revalidates the cached file after the TTL", async () => {
    const client = makeClient();
    expect(await value(client.list("ws", "f", book("vcf_url")))).toHaveLength(2);
    clock.now += 2 * 60 * 1000;
    expect(await value(client.list("ws", "f", book("vcf_url")))).toHaveLength(2);
    expect(seen.at(-1)?.ifNoneMatch).toBe('"v1"');
  });

  test("probe uses HEAD for a .vcf URL", async () => {
    await value(makeClient().probe(book("vcf_url")));
    expect(seen.at(-1)?.method).toBe("HEAD");
  });
});

describe("council hardening", () => {
  test("book credentials are not sent to an absolute href on another origin", async () => {
    await value(
      makeClient().fetchCard(book(), {
        href: `https://other.test:${port}/book/a.vcf`,
        uid: "uid-a",
        etag: null,
      }),
    );
    expect(seen.at(-1)?.host).toBe(`other.test:${port}`);
    expect(seen.at(-1)?.authorization).toBeNull();
  });

  test("a 404 reached through a cross-origin redirect is not Missing", async () => {
    const result = await failure(
      makeClient().fetchCard(book(), { href: "/book/moved.vcf", uid: "x", etag: null }),
    );
    expect(result).toBe("unavailable:server");
  });

  test("changed hrefs are fetched in multiget batches of 100", async () => {
    state.cards = new Map(
      Arr.map(
        Arr.range(1, 150),
        (i) => [`/book/c${i}.vcf`, { etag: `"${i}"`, text: vcard(`uid-${i}`, `P${i}`) }] as const,
      ),
    );
    const cards = await value(makeClient().list("ws", "big", book()));
    expect(cards).toHaveLength(150);
    expect(Arr.map(seen, (s) => s.method)).toEqual(["PROPFIND", "REPORT", "REPORT"]);
  });

  test("an unparsable APP_ORIGIN fails closed", async () => {
    const client = makeCarddavClient({
      appOrigin: "not an origin",
      policy: testPolicy({ port, table }).policy,
    });
    expect(await failure(client.probe(book()))).toStartWith("refused:");
  });
});

describe("per-book cap during listing", () => {
  const bigNote = (i: number) => `NOTE:${Str.repeat(10_000)("x")}${i}`;
  const fill = () => {
    state.cards = new Map(
      Arr.map(Arr.range(1, 300), (i) => {
        const text = Str.replace(
          "END:VCARD",
          `${bigNote(i)}\r\nEND:VCARD`,
        )(vcard(`uid-${i}`, `P${i}`));
        return [`/book/c${i}.vcf`, { etag: `"${i}"`, text }] as const;
      }),
    );
  };

  test("refuses after the first batch that crosses the cap", async () => {
    fill();
    expect(await failure(makeClient({ perBookBytes: 100_000 }).list("ws", "huge", book()))).toBe(
      "unavailable:too_large",
    );
    expect(Arr.map(seen, (s) => s.method)).toEqual(["PROPFIND", "REPORT"]);
  });

  test("refuses from the PROPFIND member count before any multiget", async () => {
    fill();
    expect(await failure(makeClient({ perBookBytes: 10_000 }).list("ws", "huge", book()))).toBe(
      "unavailable:too_large",
    );
    expect(Arr.map(seen, (s) => s.method)).toEqual(["PROPFIND"]);
  });
});
