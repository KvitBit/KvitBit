import type { AuthClient } from "../shared/auth-port";
import { useAccountForms } from "./account-forms";

export function AccountFormsProbe({
  auth,
  sink,
}: {
  readonly auth: AuthClient;
  readonly sink: (value: ReturnType<typeof useAccountForms>) => void;
}) {
  sink(
    useAccountForms({
      auth,
      initialName: "Ada",
      tab: "security",
      userId: "u1",
      userEmail: "ada@example.test",
    }),
  );
  return null;
}
