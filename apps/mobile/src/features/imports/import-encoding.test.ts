import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import { decodeImportExport } from "./import-encoding";

test("decodes Czech exports with Unicode, an XML encoding declaration, or a legacy CSV", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const modern = new TextEncoder().encode("Příliš žluťoučký kůň");
      const legacy = [0x50, 0xf8, 0xed, 0x6c, 0x69, 0x9a];
      const xml = new TextEncoder().encode('<?xml version="1.0" encoding="Windows-1250"?>');
      const modernText = yield* decodeImportExport(modern);
      const legacyText = yield* decodeImportExport(Uint8Array.from(legacy));
      const xmlText = yield* decodeImportExport(Uint8Array.from([...xml, ...legacy]));
      expect(modernText).toBe("Příliš žluťoučký kůň");
      expect(legacyText).toBe("Příliš");
      expect(xmlText).toBe('<?xml version="1.0" encoding="Windows-1250"?>Příliš');
    }),
  ));
