import { describe, expect, test } from "bun:test";
import { Api } from "@kvitbit/api-contract";
import { userOperationPort } from "@kvitbit/core/contract";
import * as Arr from "effect/Array";
import * as HttpApi from "effect/http-api/HttpApi";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Rec from "effect/Record";
import * as Str from "effect/String";

import {
  COMMAND_IDS,
  COMMANDS,
  CORE_OPERATION_COMMANDS,
  commandSpec,
  type RouteAt,
} from "../../src/commands";
import { commands as csCommands, palette as csPalette } from "../../src/i18n/catalog/cs/commands";
import { commands as enCommands, palette as enPalette } from "../../src/i18n/catalog/en/commands";
import { Routes } from "../../src/view-models/routes";
import { SLUG, subjectOf } from "./support";

const sorted = (values: ReadonlyArray<string>) => Arr.sort(values, Order.String);

describe("core-op parity", () => {
  test("the map covers exactly userOperationPort", () => {
    expect(sorted(Rec.keys(CORE_OPERATION_COMMANDS))).toEqual(sorted(userOperationPort));
  });

  test("each operation's command exists and lists the operation", () => {
    for (const [op, id] of Rec.toEntries(CORE_OPERATION_COMMANDS)) {
      const spec = Option.getOrThrow(commandSpec(id));
      expect({ op, listed: spec.core.includes(op) }).toEqual({ op, listed: true });
    }
  });

  test("commands name only user operations (runtime ones such as Workspaces.enter stay out)", () => {
    const user = new Set<string>(userOperationPort);
    const named = Arr.flatMap(COMMANDS, (spec) => spec.core);
    expect(Arr.filter(named, (op) => !user.has(op))).toEqual([]);
    expect(named).not.toContain("Workspaces.enter");
    expect(named).not.toContain("Workspaces.recordAccessEvent");
    expect(sorted(Arr.dedupe(named))).toEqual(sorted(userOperationPort));
  });

  test("command ids are unique and match the copy exactly", () => {
    const ids = Arr.map(COMMANDS, (spec) => spec.id);
    expect(Arr.dedupe(ids)).toHaveLength(ids.length);
    expect(sorted(ids)).toEqual(sorted(COMMAND_IDS));
  });
});

describe("bilingual copy", () => {
  test("Czech has exactly the English keys, with non-empty titles and keywords", () => {
    expect(sorted(Rec.keys(csCommands))).toEqual(sorted(Rec.keys(enCommands)));
    expect(sorted(Rec.keys(csPalette))).toEqual(sorted(Rec.keys(enPalette)));
    for (const copy of [...Rec.values(csCommands), ...Rec.values(enCommands)]) {
      expect(Str.trim(copy.title).length).toBeGreaterThan(0);
      expect(Str.trim(copy.keywords).length).toBeGreaterThan(0);
    }
  });

  test("Czech copy is translated, not left in English", () => {
    const same = Arr.filter(COMMAND_IDS, (id) => {
      const czech: string = csCommands[id].title;
      return czech === enCommands[id].title;
    });
    expect(same).toEqual([]);
    expect(
      Arr.join(
        Arr.map(Rec.values(csCommands), (c) => c.title),
        " ",
      ),
    ).toContain("ř");
  });
});

describe("routes", () => {
  test("every page-opening command builds a canonical route for its subject", () => {
    for (const spec of COMMANDS) {
      const { execution } = spec;
      if (execution._tag === "Run") continue;
      const at: RouteAt = {
        ws: SLUG,
        subject: spec.subject === null ? null : subjectOf(spec.subject),
        period: "2026-12",
      };
      const route = Option.getOrThrow(execution.route(at));
      const path = Routes.toPath(route, "/");
      expect({ id: spec.id, back: Option.isSome(Routes.fromPath(path, "/")) }).toEqual({
        id: spec.id,
        back: true,
      });
    }
  });

  test("a record command builds nothing without its subject or Workspace", () => {
    const open = Option.getOrThrow(commandSpec("document.open"));
    if (open.execution._tag !== "Navigate") throw new Error("document.open navigates");
    expect(
      open.execution.route({ ws: SLUG, subject: null, period: "2026" }).pipe(Option.isNone),
    ).toBe(true);
    expect(
      open.execution
        .route({ ws: null, subject: subjectOf("document"), period: "2026" })
        .pipe(Option.isNone),
    ).toBe(true);
  });

  test("fresh-session actions route to the settings re-auth flow; rich forms to their editor", () => {
    expect(Option.getOrThrow(commandSpec("workspace.close")).execution._tag).toBe("Reauth");
    expect(Option.getOrThrow(commandSpec("workspace.transferOwnership")).execution._tag).toBe(
      "Reauth",
    );
    expect(Option.getOrThrow(commandSpec("document.newInvoice")).execution._tag).toBe("Editor");
    expect(Option.getOrThrow(commandSpec("expense.new")).execution._tag).toBe("Editor");
    expect(Option.getOrThrow(commandSpec("template.new")).execution._tag).toBe("Editor");
    expect(Option.getOrThrow(commandSpec("document.issue")).execution._tag).toBe("Run");
  });
});

describe("HTTP-only operations", () => {
  const endpoints = new Set<string>();
  HttpApi.reflect(Api, {
    onGroup: () => undefined,
    onEndpoint: ({ group, endpoint }) => {
      endpoints.add(`${group.identifier}.${endpoint.identifier}`);
    },
  });

  test("every group.endpoint names an endpoint of the HTTP contract; site paths are auth or feedback", () => {
    const invalid = Arr.flatMap(COMMANDS, (spec) =>
      Arr.filter(spec.http, (operation) =>
        Str.startsWith("site:")(operation)
          ? !(Str.startsWith("site:/api/auth/")(operation) || operation === "site:/api/feedback")
          : !endpoints.has(operation),
      ),
    );
    expect(invalid).toEqual([]);
  });
});
