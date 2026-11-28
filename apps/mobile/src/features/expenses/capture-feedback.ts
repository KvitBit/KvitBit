import type { I18n } from "../../i18n/i18n-context";

export const captureIssueText =
  ({ local, t }: Pick<I18n, "local" | "t">) =>
  (issue: string) => {
    switch (issue) {
      case "too_large":
        return local({ cs: "Soubor je větší než 20 MB.", en: "File exceeds 20 MB limit." });
      case "unsupported_type":
        return t("expenses.attachmentViewer.allowedTypes", { types: "PDF, JPEG, PNG, HEIC" });
      default:
        return t("error.unknown");
    }
  };
