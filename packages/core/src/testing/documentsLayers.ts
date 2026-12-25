/**
 * Standalone numbering and documents test layers.
 * Kept separate from `layers.ts` so documents-only tests (such as the PGlite FK check and the
 * advance-chain property suite) do not statically pull unrelated modules into their import graph.
 */

import * as Layer from "effect/Layer";
import { DocumentActivityNone } from "../modules/documents/activity";
import { DocumentDeliveryReadsLive } from "../modules/documents/delivery";
import { DocumentFakesLive } from "../modules/documents/fakes";
import { DocumentPaymentsLive } from "../modules/documents/payments";
import { DocumentsRepoMemory } from "../modules/documents/repo";
import { DocumentSenderStub } from "../modules/documents/sender";
import { DocumentsLive } from "../modules/documents/service";
import { AlertsTestLayer } from "../modules/notifications/emit";
import { NumberingSeriesRepoMemory } from "../modules/numbering/repo";
import { NumberingSeriesLive } from "../modules/numbering/service";

/** `NumberingSeries` on the in-memory repo; needs `InMemoryPortsLive` (CoreStore, MemoryTables, IdGenerator). */
export const NumberingTestLayer = NumberingSeriesLive.pipe(
  Layer.provide(NumberingSeriesRepoMemory),
);

/**
 * `Documents` plus both stage-2 seams (`DocumentPayments`, `DocumentDeliveryReads`) on the
 * memory repo, the in-memory numbering module, the port fakes and the sender stub, exposing
 * `DocumentsRepo`, `NumberingSeries` and `DocumentFixtures` for seeding.
 * Requires `InMemoryPortsLive` (CoreStore, MemoryTables, IdGenerator, ExchangeRates).
 */
export const DocumentsTestLayer = Layer.mergeAll(
  DocumentsLive,
  DocumentPaymentsLive,
  DocumentDeliveryReadsLive,
).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      DocumentsRepoMemory,
      NumberingTestLayer,
      DocumentFakesLive,
      DocumentSenderStub,
      DocumentActivityNone,
      AlertsTestLayer,
    ),
  ),
);
