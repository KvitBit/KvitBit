import { DashboardScreen } from "../../../src/features/dashboard/dashboard-screen";
import { DocumentQuickActions } from "../../../src/features/documents/quick-actions";
import { NotificationBell } from "../../../src/features/notifications/notification-bell";

export default function Route() {
  return (
    <DashboardScreen
      headerAction={<NotificationBell />}
      renderDocumentActions={(props) => <DocumentQuickActions {...props} />}
    />
  );
}
