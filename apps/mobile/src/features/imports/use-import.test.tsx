import { afterAll, expect, mock, test } from "bun:test";
import { WorkspaceId, WorkspaceSlug, type WorkspaceSummary } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import { act } from "react";
import { ApiProvider } from "../../runtime/api-provider-view";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { SignedInTestSession, TestProviders } from "../../testing/providers";
import { WorkspaceProvider } from "../../workspace/workspace-provider";

mock.module("expo-router", expoRouterStandIn);

const file = { name: "export.xml", content: "<export/>" };
const summary = { name: "summary.csv", content: "number,total" };
let nextFile = summary;

mock.module("./import-files", () => ({
  pickImportFiles: () => Effect.succeed([{ ...nextFile, uri: `file:///cache/${nextFile.name}` }]),
  shareImportReport: () => Effect.void,
}));

const workspace: WorkspaceSummary = {
  id: WorkspaceId.make("0193a1a2-b3c4-7d5e-8f90-1234567890ab"),
  slug: WorkspaceSlug.make("acme"),
  name: "Acme",
  role: "admin",
  memberCount: 1,
  taxRegime: "vat_payer",
  closed: false,
};

const inspectResult = {
  detectedFiles: [],
  lossyWarnings: [],
  preview: {
    provider: "fakturoid",
    contactsTotal: 1,
    contactsNew: 0,
    contactsMatchedByIco: 1,
    invoicesCount: 1,
    proformasCount: 0,
    paymentsCount: 1,
    expensesCount: 0,
    warnings: [],
  },
};

const lossyResult = {
  ...inspectResult,
  detectedFiles: [
    {
      name: summary.name,
      format: "fakturoid_invoices_csv",
      category: "invoices",
      lossy: true,
    },
  ],
  lossyWarnings: [
    {
      fileName: summary.name,
      format: "fakturoid_invoices_csv",
      title: "Incomplete format",
      summary: "Use XML for line items",
      missing: ["Line items"],
      recommendation: "Use XML",
    },
  ],
  preview: {
    ...inspectResult.preview,
    contactsTotal: 0,
    contactsMatchedByIco: 0,
    invoicesCount: 0,
    paymentsCount: 0,
  },
};

const root = clientRoot();
const requests: unknown[] = [];
const server = Bun.serve({
  port: 0,
  routes: {
    [`/api/v1/workspaces/${workspace.id}/imports/inspect`]: {
      POST: async (req: Request) => {
        requests.push(await req.json());
        return Response.json(requests.length === 1 ? lossyResult : inspectResult);
      },
    },
    [`/api/v1/workspaces/${workspace.id}/imports/execute`]: {
      POST: async (req: Request) => {
        requests.push(await req.json());
        return Response.json({
          provider: "fakturoid",
          contactsImported: 1,
          documentsImported: 1,
          paymentsImported: 0,
          expensesImported: 0,
          warnings: [],
        });
      },
    },
  },
});
afterAll(() => server.stop(true));

const { ImportPreview } = await import("./import-preview");
const { ImportLossyDialog, ImportUpload } = await import("./import-upload");
const { useImportWizard } = await import("./use-import");

// biome-ignore lint/style/useComponentExportOnlyModules: This test fixture is never hot-reloaded.
function WizardControls() {
  const wizard = useImportWizard();
  const step = wizard.step;
  return (
    <div>
      <output>{step.tag}</output>
      <button type="button" aria-label="provider" onClick={() => wizard.choose("fakturoid")} />
      {step.tag === "upload" && (
        <>
          <ImportUpload provider={step.provider} wizard={wizard} />
          <button type="button" aria-label="picker" onClick={wizard.addFiles} />
          <button
            type="button"
            aria-label="inspect"
            disabled={wizard.files.length === 0 || wizard.busy !== null}
            onClick={() => wizard.inspect(step.provider)}
          />
        </>
      )}
      {step.tag === "lossy" && (
        <>
          <ImportLossyDialog
            provider={step.provider}
            inspection={step.inspection}
            wizard={wizard}
          />
          <button type="button" aria-label="replace" onClick={() => wizard.replaceLossy(step)} />
        </>
      )}
      {step.tag === "preview" && (
        <>
          <ImportPreview provider={step.provider} inspection={step.inspection} wizard={wizard} />
          <button type="button" aria-label="exclude" onClick={() => wizard.toggle("payments")} />
          <button type="button" aria-label="execute" onClick={() => wizard.execute(step)} />
        </>
      )}
    </div>
  );
}

test("native wizard sends selected files and categories to the typed import endpoints", async () => {
  await root.render(
    <TestProviders locale="en">
      <SignedInTestSession origin={server.url.origin} token={null}>
        <ApiProvider token={null} origin={server.url.origin}>
          <WorkspaceProvider
            workspace={workspace}
            workspaces={[workspace]}
            reload={() => undefined}
          >
            <WizardControls />
          </WorkspaceProvider>
        </ApiProvider>
      </SignedInTestSession>
    </TestProviders>,
  );
  const button = (id: string) =>
    root.container().querySelector<HTMLButtonElement>(`button[aria-label="${id}"]`);
  const press = async (id: string) => {
    await waitForRender({ check: () => button(id)?.disabled === false, attempts: 200, label: id });
    await act(() => button(id)?.click());
  };
  await press("provider");
  await press("picker");
  await press("inspect");
  await waitForRender({ check: () => button("replace") !== null, attempts: 200 });
  expect(root.container().textContent).toContain("Choose XML instead");
  expect(root.container().textContent).not.toContain("Continue with other files");
  nextFile = file;
  await press("replace");
  await press("inspect");
  await press("exclude");
  expect(root.container().textContent).toContain("Matched by IČO: 1");
  await press("execute");
  await waitForRender({
    check: () => root.container().querySelector("output")?.textContent === "done",
    attempts: 200,
  });
  expect(requests).toEqual([
    { provider: "fakturoid", files: [summary] },
    { provider: "fakturoid", files: [file] },
    {
      provider: "fakturoid",
      files: [file],
      include: { contacts: true, documents: true, payments: false, expenses: false },
    },
  ]);
});
