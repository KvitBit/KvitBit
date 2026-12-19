export const updateCopy = {
  accept: "mobile.updates.accept",
  required: "mobile.updates.required",
  downloading: "mobile.updates.downloading",
  working: "mobile.updates.working",
  permission: "mobile.updates.permission",
  settings: "mobile.updates.settings",
  error: "mobile.updates.error",
  retry: "mobile.updates.retry",
  fallback: "mobile.updates.fallback",
} as const;

export const updateStatus = {
  idle: { message: undefined, action: updateCopy.accept },
  working: { message: updateCopy.working, action: undefined },
  downloading: { message: updateCopy.downloading, action: undefined },
  permission: { message: updateCopy.permission, action: updateCopy.settings },
  error: { message: updateCopy.error, action: updateCopy.retry },
} as const;
