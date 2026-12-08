import {
  ContactId,
  DocumentId,
  ExpenseId,
  PriceListItemId,
  type Role,
  TemplateId,
  UserId,
  WorkspaceId,
  WorkspaceSlug,
} from "@kvitbit/domain/contract";

import type { DocumentFacts, PaletteContext, Subject, SubjectKind } from "../../src/commands";

const uuid = (tail: string) => `01932f5e-7b6a-7c3d-8e9f-${tail}`;

export const USER = UserId.make(uuid("000000000001"));
export const WS = WorkspaceId.make(uuid("000000000002"));
export const WS2 = WorkspaceId.make(uuid("000000000003"));
export const SLUG = WorkspaceSlug.make("acme");
export const DOC = DocumentId.make(uuid("0000000000d1"));
export const CONTACT = ContactId.make(uuid("0000000000c1"));
export const EXPENSE = ExpenseId.make(uuid("0000000000e1"));
export const ITEM = PriceListItemId.make(uuid("0000000000f1"));
export const TEMPLATE = TemplateId.make(uuid("0000000000a1"));

export const draft: DocumentFacts = {
  status: "draft",
  kind: "invoice",
  locked: false,
  settled: false,
};
export const issued: DocumentFacts = {
  status: "issued",
  kind: "invoice",
  locked: false,
  settled: false,
};

export const documentSubject = (facts: DocumentFacts): Subject => ({
  kind: "document",
  id: DOC,
  revision: 3,
  facts,
});

export const subjectOf = (kind: SubjectKind): Subject => {
  switch (kind) {
    case "document":
      return documentSubject(issued);
    case "contact":
      return { kind, id: CONTACT, archived: false };
    case "expense":
      return { kind, id: EXPENSE, revision: 2 };
    case "priceListItem":
      return { kind, id: ITEM, name: "Hodina práce", archived: false };
    case "template":
      return { kind, id: TEMPLATE };
  }
};

/** A signed-in owner on the Documents page, online, Czech UI. */
export const workspaceContext = (overrides: Partial<PaletteContext> = {}): PaletteContext => ({
  surface: "workspace",
  userId: USER,
  workspaceId: WS,
  role: "owner",
  closed: false,
  online: true,
  route: { _tag: "Documents", ws: SLUG, query: {} },
  subject: null,
  locale: "cs",
  ...overrides,
});

export const signedOutContext = (overrides: Partial<PaletteContext> = {}): PaletteContext => ({
  surface: "public",
  userId: null,
  workspaceId: null,
  role: null,
  closed: false,
  online: true,
  route: { _tag: "Landing" },
  subject: null,
  locale: "en",
  ...overrides,
});

export const asRole = (role: Role) => workspaceContext({ role });
