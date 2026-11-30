import { Redirect } from "expo-router";
import { InboxScreen } from "../src/features/notifications/inbox-screen";
import { hrefOf } from "../src/navigation/routes";
import { useSession } from "../src/session/session-provider";

export default function NotificationsRoute() {
  const session = useSession();
  if (session.state.status !== "signed-in") return <Redirect href={hrefOf({ _tag: "SignIn" })} />;
  return <InboxScreen />;
}
