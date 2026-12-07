import { expect, test } from "@playwright/test";
import { loadE2EEnvironment } from "../env";
import { bootstrapVerifiedUser, bootstrapWorkspace, loadSharedUser } from "../helpers/bootstrap";

const env = loadE2EEnvironment();
const deniedStatuses = [401, 403, 404];

test.describe("Roles and access control", () => {
  test("rejects workspace writes from anonymous callers and non-members", async ({
    playwright,
  }) => {
    const owner = await loadSharedUser(env);
    const outsider = await bootstrapVerifiedUser(env, "roles-rbac", "outsider");
    const anonymous = await playwright.request.newContext({
      baseURL: env.baseUrl,
      extraHTTPHeaders: { origin: env.baseUrl },
    });

    try {
      const ws = await bootstrapWorkspace(owner, { name: `Roles Studio ${env.runId}` });
      const path = `/api/v1/workspaces/${ws.id}/invitations`;
      const data = { email: `roles-rbac-nobody-${env.runId}@kvitbit.test`, role: "member" };

      await test.step("owner can list the members of their workspace", async () => {
        const res = await owner.api.get(`/api/v1/workspaces/${ws.id}/members`);
        expect(res.ok()).toBe(true);
      });

      await test.step("anonymous caller cannot invite", async () => {
        const res = await anonymous.post(path, { data });
        expect(deniedStatuses).toContain(res.status());
      });

      await test.step("signed-in non-member cannot invite", async () => {
        const res = await outsider.api.post(path, { data });
        expect(deniedStatuses).toContain(res.status());
      });
    } finally {
      await anonymous.dispose();
      await outsider.api.dispose();
      await owner.api.dispose();
    }
  });
});
