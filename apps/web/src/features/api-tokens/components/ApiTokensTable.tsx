import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "@tanstack/react-form";
import { Plus, Trash2, Key, Copy, Check, ShieldAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api";
import { createApiTokenSchema } from "@help-desk/shared";
import { Button, Input, FormAlert, FormError, fieldErrors, Dialog } from "@/components/ui";

type ApiToken = {
  id: string;
  userId: string;
  name: string;
  tokenPrefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string | null;
};

type ScopesInfo = { scopes: string[]; canGrantFullAccess: boolean };

function tokenStatus(token: ApiToken): "active" | "revoked" | "expired" {
  if (token.revokedAt) return "revoked";
  if (token.expiresAt && new Date(token.expiresAt) <= new Date()) return "expired";
  return "active";
}

const EXPIRY_MS: Record<string, number | null> = {
  never: null,
  "30d": 30 * 24 * 60 * 60 * 1000,
  "90d": 90 * 24 * 60 * 60 * 1000,
  "1y": 365 * 24 * 60 * 60 * 1000,
};

function CreateApiTokenModal({ onClose, onCreated }: { onClose: () => void; onCreated: (token: string) => void }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const { t } = useTranslation("apiTokens");

  const { data: scopesInfo, isLoading: scopesLoading } = useQuery({
    queryKey: ["api-token-scopes"],
    queryFn: async () => {
      const res = await api.apiTokens.scopes.$get();
      const body = (await res.json()) as any;
      return (body?.data ?? { scopes: [], canGrantFullAccess: false }) as ScopesInfo;
    },
  });

  const form = useForm({
    defaultValues: { name: "", scopes: [] as string[], expiresAt: null as string | null },
    validators: { onChange: createApiTokenSchema as any },
    onSubmit: async ({ value }) => {
      setError(null);
      try {
        const res = await api.apiTokens.index.$post({ json: value as any });
        const body = (await res.json()) as any;
        if (!res.ok) {
          setError(body?.error?.message || body?.message || t("create.failed"));
          return;
        }
        queryClient.invalidateQueries({ queryKey: ["api-tokens"] });
        onCreated(body.data.token);
      } catch (err: any) {
        setError(err.message || t("create.failed"));
      }
    },
  });

  return (
    <Dialog open onClose={onClose} title={t("create.title")} className="max-w-lg">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          e.stopPropagation();
          form.handleSubmit();
        }}
        className="p-5 space-y-4"
      >
        <FormAlert>{error ?? undefined}</FormAlert>

        <form.Field
          name="name"
          children={(field: any) => (
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-on-surface">{t("create.name")} *</label>
              <Input
                dense
                autoFocus
                value={field.state.value}
                onBlur={field.handleBlur}
                onChange={(e: any) => field.handleChange(e.target.value)}
                placeholder={t("create.namePlaceholder")}
              />
              <FormError>{fieldErrors(field.state.meta.errors)}</FormError>
            </div>
          )}
        />

        <form.Field
          name="scopes"
          children={(field: any) => {
            const selected: string[] = field.state.value;
            const options = scopesInfo?.scopes ?? [];
            const toggle = (scope: string) => {
              field.handleChange(
                selected.includes(scope) ? selected.filter((s) => s !== scope) : [...selected, scope],
              );
            };
            return (
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-on-surface">{t("create.scopes")} *</label>
                <p className="text-[11px] text-on-surface-variant/50">{t("create.scopesHint")}</p>
                <div className="max-h-48 overflow-y-auto border border-outline-variant rounded-lg divide-y divide-outline-variant">
                  {scopesLoading ? (
                    <div className="p-3 text-xs text-on-surface-variant/50">{t("create.loadingScopes")}</div>
                  ) : options.length === 0 ? (
                    <div className="p-3 text-xs text-on-surface-variant/50">{t("create.noScopes")}</div>
                  ) : (
                    options.map((scope) => (
                      <label
                        key={scope}
                        className="flex items-center gap-2 px-3 py-2 text-xs text-on-surface cursor-pointer hover:bg-white/3"
                      >
                        <input
                          type="checkbox"
                          checked={selected.includes(scope)}
                          onChange={() => toggle(scope)}
                          className="accent-primary"
                        />
                        <code className="text-[11px]">{scope}</code>
                      </label>
                    ))
                  )}
                  {scopesInfo?.canGrantFullAccess && (
                    <label className="flex items-center gap-2 px-3 py-2 text-xs text-on-surface cursor-pointer hover:bg-white/3 bg-amber-400/5">
                      <input
                        type="checkbox"
                        checked={selected.includes("*")}
                        onChange={() => toggle("*")}
                        className="accent-primary"
                      />
                      <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                      <span>{t("create.fullAccess")}</span>
                    </label>
                  )}
                </div>
                <FormError>{fieldErrors(field.state.meta.errors)}</FormError>
              </div>
            );
          }}
        />

        <form.Field
          name="expiresAt"
          children={(field: any) => (
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-on-surface">{t("create.expiresIn")}</label>
              <select
                className="w-full px-3 py-2 bg-surface-container-high border border-outline-variant rounded-lg text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/50"
                defaultValue="never"
                onChange={(e) => {
                  const ms = EXPIRY_MS[e.target.value];
                  field.handleChange(ms ? new Date(Date.now() + ms).toISOString() : null);
                }}
              >
                <option value="never">{t("create.expiryOptions.never")}</option>
                <option value="30d">{t("create.expiryOptions.30d")}</option>
                <option value="90d">{t("create.expiryOptions.90d")}</option>
                <option value="1y">{t("create.expiryOptions.1y")}</option>
              </select>
            </div>
          )}
        />

        <div className="flex gap-2 justify-end pt-1">
          <Button type="button" variant="secondary" onClick={onClose}>
            {t("actions.cancel")}
          </Button>
          <form.Subscribe
            selector={(s: any): [boolean, boolean] => [s.canSubmit, s.isSubmitting]}
            children={([canSubmit, isSubmitting]: [boolean, boolean]) => (
              <Button type="submit" disabled={!canSubmit} loading={isSubmitting}>
                {!isSubmitting && t("create.submit")}
              </Button>
            )}
          />
        </div>
      </form>
    </Dialog>
  );
}

function RevealTokenModal({ token, onClose }: { token: string; onClose: () => void }) {
  const { t } = useTranslation("apiTokens");
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    await navigator.clipboard.writeText(token);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Dialog open onClose={onClose} title={t("reveal.title")} className="max-w-lg">
      <div className="p-5 space-y-4">
        <FormAlert>{t("reveal.warning")}</FormAlert>
        <div className="flex items-center gap-2">
          <code className="flex-1 px-3 py-2.5 bg-surface-container-high border border-outline-variant rounded-lg text-xs text-on-surface break-all">
            {token}
          </code>
          <Button type="button" variant="secondary" onClick={copy} aria-label={t("reveal.copy")}>
            {copied ? <Check className="w-4 h-4 text-primary" /> : <Copy className="w-4 h-4" />}
          </Button>
        </div>
        <div className="flex justify-end">
          <Button type="button" onClick={onClose}>
            {t("reveal.done")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function RevokeTokenConfirm({ token, onClose }: { token: ApiToken; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { t } = useTranslation("apiTokens");
  const mutation = useMutation({
    mutationFn: async () => {
      const res = await api.apiTokens[":id"].$delete({ param: { id: token.id } });
      const body = (await res.json()) as any;
      if (!res.ok) throw new Error(body?.error?.message || body?.message || t("revoke.failed"));
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["api-tokens"] });
      onClose();
    },
  });

  return (
    <Dialog open onClose={onClose} title={t("revoke.title")}>
      <div className="p-5 space-y-4">
        <p className="text-sm text-on-surface-variant">
          {t("revoke.confirmPrefix")} <span className="font-semibold text-on-surface">{token.name}</span>
          {t("revoke.confirmSuffix")}
        </p>
        <FormError>{mutation.error ? (mutation.error as Error).message : undefined}</FormError>
        <div className="flex gap-2 justify-end">
          <Button variant="secondary" onClick={onClose}>
            {t("actions.cancel")}
          </Button>
          <Button variant="danger" onClick={() => mutation.mutate()} disabled={mutation.isPending} loading={mutation.isPending}>
            {!mutation.isPending && t("revoke.button")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function StatusBadge({ status }: { status: "active" | "revoked" | "expired" }) {
  const { t } = useTranslation("apiTokens");
  const cls =
    status === "active"
      ? "bg-primary/10 text-primary border-primary/20"
      : status === "expired"
        ? "bg-amber-400/10 text-amber-400 border-amber-400/20"
        : "bg-error-container/40 text-error border-error/20";
  return (
    <span className={`inline-flex px-2 py-0.5 text-[10px] font-medium rounded-full border ${cls}`}>
      {t(`table.status.${status}`)}
    </span>
  );
}

export function ApiTokensTable() {
  const [showCreate, setShowCreate] = useState(false);
  const [revealToken, setRevealToken] = useState<string | null>(null);
  const [revokeToken, setRevokeToken] = useState<ApiToken | null>(null);
  const { t } = useTranslation("apiTokens");

  const { data: response, isLoading, error } = useQuery({
    queryKey: ["api-tokens"],
    queryFn: async () => {
      const res = await api.apiTokens.index.$get();
      const body = (await res.json()) as any;
      return body as { data: ApiToken[] };
    },
  });

  const tokens: ApiToken[] = response?.data ?? [];

  return (
    <>
      {showCreate && (
        <CreateApiTokenModal
          onClose={() => setShowCreate(false)}
          onCreated={(token) => {
            setShowCreate(false);
            setRevealToken(token);
          }}
        />
      )}
      {revealToken && <RevealTokenModal token={revealToken} onClose={() => setRevealToken(null)} />}
      {revokeToken && <RevokeTokenConfirm token={revokeToken} onClose={() => setRevokeToken(null)} />}

      <div className="flex items-center justify-between mb-4">
        <p className="text-xs text-on-surface-variant/50">{t("subtitle")}</p>
        <Button onClick={() => setShowCreate(true)}>
          <Plus className="w-4 h-4" />
          {t("newToken")}
        </Button>
      </div>

      <div className="bg-surface-container border border-outline-variant rounded-xl overflow-hidden">
        {isLoading ? (
          <div className="p-8 space-y-3">
            {[...Array(3)].map((_, i) => (
              <div key={i} className="h-10 bg-white/5 rounded animate-pulse" />
            ))}
          </div>
        ) : error ? (
          <div className="p-8 text-center text-error text-sm">{t("table.loadFailed")}</div>
        ) : (
          <table className="w-full text-left">
            <thead className="border-b border-outline-variant">
              <tr>
                <th className="px-4 py-3 text-[11px] font-semibold text-on-surface-variant/50 uppercase tracking-wider">{t("table.cols.name")}</th>
                <th className="px-4 py-3 text-[11px] font-semibold text-on-surface-variant/50 uppercase tracking-wider">{t("table.cols.token")}</th>
                <th className="px-4 py-3 text-[11px] font-semibold text-on-surface-variant/50 uppercase tracking-wider">{t("table.cols.scopes")}</th>
                <th className="px-4 py-3 text-[11px] font-semibold text-on-surface-variant/50 uppercase tracking-wider">{t("table.cols.lastUsed")}</th>
                <th className="px-4 py-3 text-[11px] font-semibold text-on-surface-variant/50 uppercase tracking-wider">{t("table.cols.status")}</th>
                <th className="px-4 py-3 text-[11px] font-semibold text-on-surface-variant/50 uppercase tracking-wider text-right">{t("table.cols.actions")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant">
              {tokens.map((token) => {
                const status = tokenStatus(token);
                return (
                  <tr key={token.id} className="hover:bg-white/3 transition-colors">
                    <td className="px-4 py-3 text-sm font-medium text-on-surface">{token.name}</td>
                    <td className="px-4 py-3 text-xs text-on-surface-variant/60">
                      <code>{token.tokenPrefix}…</code>
                    </td>
                    <td className="px-4 py-3 text-xs text-on-surface-variant/60">
                      {token.scopes.includes("*") ? t("create.fullAccess") : t("table.scopeCount", { count: token.scopes.length })}
                    </td>
                    <td className="px-4 py-3 text-xs text-on-surface-variant/60">
                      {token.lastUsedAt ? new Date(token.lastUsedAt).toLocaleString() : t("table.never")}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={status} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        onClick={() => setRevokeToken(token)}
                        disabled={status === "revoked"}
                        className="p-1.5 rounded text-on-surface-variant/50 hover:text-error hover:bg-error-container/20 transition-colors disabled:opacity-30 disabled:pointer-events-none"
                        title={t("revoke.button")}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                );
              })}
              {tokens.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-16 text-center">
                    <div className="flex flex-col items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
                        <Key className="w-5 h-5 text-primary" />
                      </div>
                      <p className="text-sm font-medium text-on-surface">{t("table.empty.title")}</p>
                      <button
                        onClick={() => setShowCreate(true)}
                        className="text-xs text-primary hover:text-primary/80 font-medium transition-colors"
                      >
                        {t("table.empty.create")}
                      </button>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
