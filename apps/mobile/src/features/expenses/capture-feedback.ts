import type { I18n } from "../../i18n/i18n-context";

export const captureIssueText =
  ({ t }: Pick<I18n, "t">) =>
  (issue: string) => {
    switch (issue) {
      case "too_large":
        return t("mobile.expenses.fileExceeds20MbLimit");
      case "unsupported_type":
        return t("expenses.attachmentViewer.allowedTypes", { types: "PDF, JPEG, PNG, HEIC" });
      default:
        return t("error.unknown");
    }
  };
