import { describe, expect, test } from "bun:test";
import * as BigDecimal from "effect/BigDecimal";
import * as Result from "effect/Result";
import { epc, spayd, toSvg } from "../../packages/adapters/src/qr";
import { decodeQrSvg, parseEpc, parseSpayd } from "./qr";

const IBAN = "CZ6508000000192000145399";
const EUR_IBAN = "DE89370400440532013000";
const MODULE_RUN = /M(\d+) (\d+)h(\d+)v1h-\d+z/g;
const VIEW_BOX_SIZE = /viewBox="0 0 (\d+)/;

const spaydPayload = (message?: string): string => {
  const input = {
    iban: IBAN,
    bic: "GIBACZPX",
    amount: BigDecimal.fromStringUnsafe("48400.00"),
    variableSymbol: "20260042",
    recipientName: "Ateliér Kalný s.r.o.",
  };
  return Result.getOrThrow(spayd(message === undefined ? input : { ...input, message }));
};

const epcPayload = (remittance: { reference: string } | { text: string }): string =>
  Result.getOrThrow(
    epc({
      iban: EUR_IBAN,
      bic: "COBADEFFXXX",
      beneficiaryName: "Ateliér Kalný s.r.o.",
      amount: BigDecimal.fromStringUnsafe("1815.00"),
      remittance,
    }),
  );

/** The adapter's `<path>` run format, as embedded in PDFs. */
const adapterSvg = (payload: string): string => toSvg(payload, { margin: 4 });

/**
 * The web `/i/<token>` format of `apps/web/src/page/public/_qr.etsx` (one `<rect>` per dark
 * module, `svgImage` percent-encoding). The module matrix comes from the adapter's runs, which
 * differ from the web renderer only in markup, so the rect parsing is checked against the real
 * markup shape.
 */
const webSvg = (payload: string): string => {
  const svg = adapterSvg(payload);
  const size = Number(VIEW_BOX_SIZE.exec(svg)?.[1]);
  const rects = [...svg.matchAll(MODULE_RUN)].flatMap(([, x = "0", y = "0", run = "0"]) =>
    Array.from(
      { length: Number(run) },
      (_, offset) => `<rect x="${Number(x) + offset}" y="${y}" width="1" height="1"/>`,
    ),
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="168" height="168" viewBox="0 0 ${size} ${size}" fill="black" shape-rendering="crispEdges" focusable="false" aria-hidden="true"><rect width="${size}" height="${size}" fill="white"/>${rects.join("")}</svg>`;
};

const webDataUrl = (payload: string): string =>
  `data:image/svg+xml,${encodeURIComponent(webSvg(payload))}`;

describe("decodeQrSvg round trips", () => {
  test("SPAYD through the adapter <path> format", () => {
    const payload = spaydPayload("Faktura 2026-0042");
    expect(decodeQrSvg(adapterSvg(payload))).toBe(payload);
  });

  test("EPC through the adapter <path> format, with reference and with free text", () => {
    for (const remittance of [{ reference: "RF18539007547034" }, { text: "Faktura 2026-0042" }]) {
      const payload = epcPayload(remittance);
      expect(decodeQrSvg(adapterSvg(payload))).toBe(payload);
    }
  });

  test("SPAYD and EPC through the web percent-encoded <rect> data URL", () => {
    const spaydText = spaydPayload("Faktura 2026-0042");
    const epcText = epcPayload({ text: "Faktura 2026-0042" });
    expect(decodeQrSvg(webDataUrl(spaydText))).toBe(spaydText);
    expect(decodeQrSvg(webDataUrl(epcText))).toBe(epcText);
  });

  test("raw <rect> SVG and base64 data URLs", () => {
    const payload = spaydPayload();
    expect(decodeQrSvg(webSvg(payload))).toBe(payload);
    const base64 = `data:image/svg+xml;base64,${Buffer.from(webSvg(payload)).toString("base64")}`;
    expect(decodeQrSvg(base64)).toBe(payload);
  });

  test("ignores the white background and honors a custom module colour and margin", () => {
    const payload = spaydPayload();
    expect(decodeQrSvg(toSvg(payload, { color: "#09090B", margin: 8 }))).toBe(payload);
  });

  test("keeps escaped * and % in SPAYD message text intact", () => {
    const payload = spaydPayload("Sleva 10% *akce*");
    const { MSG } = parseSpayd(decodeQrSvg(adapterSvg(payload)) ?? "").fields;
    expect(MSG).toBe("SLEVA 10% *AKCE*");
  });

  test("throws when the SVG holds no modules and returns null for an unreadable symbol", () => {
    expect(() =>
      decodeQrSvg('<svg viewBox="0 0 10 10"><rect width="10" height="10" fill="white"/></svg>'),
    ).toThrow("no <rect> or <path> QR modules");
    expect(
      decodeQrSvg('<svg viewBox="0 0 10 10"><rect x="1" y="1" width="1" height="1"/></svg>'),
    ).toBeNull();
  });
});

describe("parseSpayd", () => {
  test("splits header, version and fields", () => {
    const parsed = parseSpayd(spaydPayload("Faktura 2026-0042"));
    expect(parsed.version).toBe("1.0");
    expect(parsed.fields).toMatchObject({
      ACC: `${IBAN}+GIBACZPX`,
      AM: "48400.00",
      CC: "CZK",
      "X-VS": "20260042",
      MSG: "FAKTURA 2026-0042",
    });
  });

  test("rejects a payload without the SPD header", () => {
    expect(() => parseSpayd("BCD\n002")).toThrow("SPD header");
  });
});

describe("parseEpc", () => {
  test("reads the free-text variant", () => {
    expect(parseEpc(epcPayload({ text: "Faktura 2026-0042" }))).toEqual({
      version: "002",
      bic: "COBADEFFXXX",
      name: "Ateliér Kalný s.r.o.",
      iban: EUR_IBAN,
      currency: "EUR",
      amount: "1815.00",
      reference: "",
      text: "Faktura 2026-0042",
    });
  });

  test("reads the structured-reference variant", () => {
    const parsed = parseEpc(epcPayload({ reference: "RF18539007547034" }));
    expect(parsed.reference).toBe("RF18539007547034");
    expect(parsed.text).toBe("");
  });

  test("rejects a payload without the BCD header", () => {
    expect(() => parseEpc("SPD*1.0")).toThrow("BCD/SCT header");
  });
});
