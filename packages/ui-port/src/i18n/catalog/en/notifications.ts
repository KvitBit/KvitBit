import type { EnSection } from "../../types";

/** Member Alerts inbox, bell, System Notice and account notification preferences (ADR-0009). */
export const notifications = {
  "notifications.bell": "Notifications",
  "notifications.bellUnread": {
    one: "{count} unread notification",
    other: "{count} unread notifications",
  },
  "notifications.title": "Notifications",
  "notifications.tab.unread": "Unread",
  "notifications.tab.all": "All",
  "notifications.markAllRead": "Mark all as read",
  "notifications.markRead": "Mark as read",
  "notifications.empty.unread": "You're all caught up.",
  "notifications.empty.all": "No notifications yet.",
  "notifications.loadMore": "Load more",
  "notifications.loadFailed": "Notifications could not be loaded.",
  "notifications.unknownWorkspace": "Other workspace",

  "notifications.topic.document.delivery_failed.title": "Email delivery failed",
  "notifications.topic.document.delivery_failed.body": "Document {number} could not be delivered.",
  "notifications.topic.document.delivery_failed.bodyReason":
    "Document {number} could not be delivered: {reason}",

  "notifications.topic.recurring.failed.title": "Recurring invoice failed",
  "notifications.topic.recurring.failed.body": "The run due {occurrence} did not issue an invoice.",
  "notifications.topic.recurring.failed.bodyReason":
    "The run due {occurrence} did not issue an invoice: {reason}",
  "notifications.topic.export.failed.title": "Export failed",
  "notifications.topic.export.failed.body": "An export could not be completed. Try again.",
  "notifications.topic.member.joined.title": "New team member",
  "notifications.topic.member.joined.body": "Someone joined the workspace as {role}.",
  "notifications.topic.workspace.api_key_created.title": "API key created",
  "notifications.topic.workspace.api_key_created.body": 'A new API key "{name}" was created.',
  "notifications.topic.carddav.server_unstable.title": "Address book unreachable",
  "notifications.topic.carddav.server_unstable.body":
    "Address book {name} failed {count} checks in a row.",
  "notifications.topic.carddav.server_damaged.title": "Address book down",
  "notifications.topic.carddav.server_damaged.body": {
    one: "Address book {name} stopped working. {count} recurring invoice was paused.",
    other: "Address book {name} stopped working. {count} recurring invoices were paused.",
  },
  "notifications.topic.unknown.title": "Notification",
  "notifications.topic.unknown.body": "Update the app to see the details.",

  "notifications.systemNotice.dismiss": "Dismiss",
  "notifications.systemNotice.label": "Service notice",

  "account.notifications.title": "Notifications",
  "account.notifications.intro": "Choose how Kvitbit tells you about events in your workspaces.",
  "account.notifications.channel.email": "Email",
  "account.notifications.channel.in_app": "In app",
  "account.notifications.mandatory": "Always on",
  "account.notifications.saved": "Notification settings saved.",
  "account.notifications.topic.document.delivery_failed": "Failed document emails",
  "account.notifications.topic.recurring.failed": "Failed recurring invoices",
  "account.notifications.topic.export.failed": "Failed exports",
  "account.notifications.topic.member.joined": "New team members",
  "account.notifications.topic.workspace.api_key_created": "New API keys",
  "account.notifications.topic.carddav.server_unstable": "Unreachable address books",
  "account.notifications.topic.carddav.server_damaged": "Address books that stopped working",
} as const satisfies EnSection;
