/**
 * `@kvitbit/core/testing`: every module's test layer, memory repositories, fakes and their test
 * controls live under `src/testing` (or deep module paths) and are absent from module barrels.
 */

import { describe, expect, test } from "bun:test";
import * as Testing from "@kvitbit/core/testing";
import * as EffectArray from "effect/Array";
import * as EffectRecord from "effect/Record";
import * as AddressBooks from "../src/modules/addressBooks";
import * as BankMovements from "../src/modules/bankMovements";
import * as Contacts from "../src/modules/contacts";
import * as Documents from "../src/modules/documents";
import { StartedDeliveries } from "../src/modules/documents/deliveries/jobs";
import { DocumentFixtures } from "../src/modules/documents/fakes";
import * as Expenses from "../src/modules/expenses";
import * as Notifications from "../src/modules/notifications";
import * as Numbering from "../src/modules/numbering";
import * as Payments from "../src/modules/payments";
import { PaymentFixtures } from "../src/modules/payments/fakes";
import * as PriceList from "../src/modules/pricelist";
import * as Recurring from "../src/modules/recurring";
import * as Reports from "../src/modules/reports";
import { FakeExportWorkflow } from "../src/modules/reports/exports";
import * as ShareLinks from "../src/modules/sharelinks";
import { ShareLinkKeysTest } from "../src/modules/sharelinks/ports";
import * as TaxProfile from "../src/modules/taxProfile";
import * as Workspaces from "../src/modules/workspaces";
import * as TestingLayers from "../src/testing/layers";
import * as TestingPorts from "../src/testing/ports";
import * as TestingTestCore from "../src/testing/TestCore";

const PRODUCTION_BARRELS = {
  AddressBooks,
  BankMovements,
  Contacts,
  Documents,
  Expenses,
  Notifications,
  Numbering,
  Payments,
  PriceList,
  Recurring,
  Reports,
  ShareLinks,
  TaxProfile,
  Workspaces,
};

/** Names of test layers, memory repositories, fakes, fixtures, stubs and test controls. */
const TEST_NAME =
  /TestLayer$|Memory$|^Fake|Fake$|FakesLive$|Fixtures$|^Capture|^Started|KeysTest$|None$|Stub$|^fakePdfBytes$/;

type ModuleBarrel = (typeof PRODUCTION_BARRELS)[keyof typeof PRODUCTION_BARRELS];
const testNames = (mod: ModuleBarrel) =>
  EffectArray.filter(Object.getOwnPropertyNames(mod), (name) => TEST_NAME.test(name));

const TESTING_SOURCES = {
  layers: TestingLayers,
  ports: TestingPorts,
  TestCore: TestingTestCore,
};

describe("the testing entry", () => {
  test.each(EffectRecord.toEntries(PRODUCTION_BARRELS))(
    "%s barrel exports no test layers, memory repos, fakes or controls",
    (_, mod) => {
      expect(testNames(mod)).toEqual([]);
    },
  );

  test.each(EffectRecord.toEntries(TESTING_SOURCES))(
    "re-exports every symbol from src/testing/%s identically",
    (_, source) => {
      const names = EffectArray.filter(
        Object.getOwnPropertyNames(source),
        (name) => name !== "__esModule" && name !== "default",
      );
      const missing = EffectArray.filter(
        names,
        (name) =>
          Object.getOwnPropertyDescriptor(Testing, name)?.value !==
          Object.getOwnPropertyDescriptor(source, name)?.value,
      );
      expect(missing).toEqual([]);
    },
  );

  test("carries the controls and layers the e2e tests drive", () => {
    expect(Testing).toMatchObject({
      DocumentsTestLayer: TestingLayers.DocumentsTestLayer,
      PaymentsTestLayer: TestingLayers.PaymentsTestLayer,
      WorkspacesTestLayer: TestingLayers.WorkspacesTestLayer,
      ShareLinksTestLayer: TestingLayers.ShareLinksTestLayer,
      StartedDeliveries,
      FakeExportWorkflow,
      DocumentFixtures,
      PaymentFixtures,
      ShareLinkKeysTest,
    });
  });
});
