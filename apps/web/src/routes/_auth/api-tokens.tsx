import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ApiTokensTable } from "@/features/api-tokens/components/ApiTokensTable";

export const Route = createFileRoute("/_auth/api-tokens")({
  component: ApiTokens,
});

function ApiTokens() {
  const { t } = useTranslation("apiTokens");
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-[15px] font-semibold text-on-surface">{t("title")}</h1>
        <p className="text-xs text-on-surface-variant mt-1">{t("subtitle")}</p>
      </div>

      <ApiTokensTable />
    </div>
  );
}
