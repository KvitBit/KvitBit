import type { ReactNode } from "react";
import { type NativePush, nativePush } from "../shared/native-push";
import { EnrollmentContext, useEnrollment } from "../shared/push-enrollment-context";

export function PushEnrollmentProvider(props: {
  readonly children: ReactNode;
  readonly accountId?: string | null;
  readonly push?: NativePush;
}) {
  const enrollment = useEnrollment({
    push: props.push ?? nativePush,
    accountId: props.accountId === undefined ? "local" : props.accountId,
  });
  return (
    <EnrollmentContext.Provider value={enrollment}>{props.children}</EnrollmentContext.Provider>
  );
}
