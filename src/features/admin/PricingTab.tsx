// admin feature: PricingTab; dynamic token billing registry, conversion settings,
// provider policies and the actual-usage/charge inspector (migration 0018).
import {
  AlertTriangle,
  CheckCircle2,
  Coins,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useAdminT } from "@/features/admin/adminStrings";
import { apiFetch } from "@/lib/api";
import { cn } from "@/lib/utils";

const CARD = "rounded-[16px] border border-[var(--border)] bg-[var(--surface-glass)] backdrop-blur-xl";
const SELECT =
  "h-9 w-full rounded-[12px] border border-[var(--border)] bg-[var(--surface-1)] px-2.5 text-[13px] text-foreground";
const POLICIES = ["estimate_conservative", "charge_reservation", "release"] as const;

interface PricingEntry {
  id: string;
  providerId: string;
  providerName: string | null;
  modelId: string | null;
  modelName: string | null;
  upstreamId: string;
  inputPerMtok: string | null;
  outputPerMtok: string | null;
  cachedInputPerMtok: string | null;
  cacheWritePerMtok: string | null;
  reasoningPerMtok: string | null;
  otherPrices: Record<string, string>;
  currency: string;
  pricingSource: string;
  lastVerifiedAt: string | null;
  enabled: boolean;
  useProviderReportedCost: boolean;
  /** Per-model credit multiplier (0019); "1.000" = exactly the price. */
  creditMultiplier: string | null;
  notes: string | null;
  updatedAt: string;
}

interface UnpricedModel {
  modelId: string;
  providerId: string;
  providerName: string | null;
  upstreamId: string;
  displayName: string | null;
  enabled: boolean;
  sitePaid: boolean;
}

interface ProviderOption {
  id: string;
  name: string | null;
  enabled: boolean;
}

interface ProviderPolicy {
  providerId: string;
  providerName: string | null;
  missingUsagePolicy: string | null;
  priceAdjustmentPercent: string;
  minRequestCredits: string | null;
  notes: string | null;
}

interface BillingSettingsView {
  creditsPerUsd: string;
  marginPercent: string;
  creditQuantum: string;
  minRequestCredits: string;
  missingUsagePolicy: string;
  estimateCharsPerToken: string;
}

interface PricingResponse {
  entries: PricingEntry[];
  unpricedModels: UnpricedModel[];
  providers: ProviderOption[];
  policies: ProviderPolicy[];
  settings: BillingSettingsView;
}

interface UsageEvent {
  id: string;
  userId: string;
  providerName: string | null;
  modelName: string | null;
  upstreamModelId: string | null;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  cacheWriteTokens: number;
  costUsd: string | null;
  estimatedCostUsd: string | null;
  estimatedCredits: string | null;
  creditsCharged: string;
  creditsPerUsd: string | null;
  marginPercent: string | null;
  usageSource: string | null;
  settlementStatus: string | null;
  billingFlags: string[];
  status: string | null;
  createdAt: string;
}

interface UsageResponse {
  days: number;
  limit: number;
  /** True when the page is not the whole window (totals cover the page only). */
  truncated?: boolean;
  totals: {
    requests: number;
    costUsd: string;
    estimatedCostUsd: string;
    credits: string;
    estimatedCredits: string;
    actual: number;
    partial: number;
    estimated: number;
    uncertain: number;
  };
  byModel: {
    model: string;
    requests: number;
    costUsd: string;
    credits: string;
    estimatedCredits: string;
    uncertain: number;
  }[];
  events: UsageEvent[];
}

interface PriceForm {
  providerId: string;
  modelId: string;
  upstreamId: string;
  inputPerMtok: string;
  outputPerMtok: string;
  cachedInputPerMtok: string;
  cacheWritePerMtok: string;
  reasoningPerMtok: string;
  /** Per-model credit multiplier: 2 = twice the base rate, 0.5 = half. */
  creditMultiplier: string;
  /**
   * Additional categories (`other_prices`). The form has no field for them,
   * but they are carried through an edit so saving never drops them.
   */
  otherPrices: Record<string, string>;
  pricingSource: string;
  lastVerifiedAt: string;
  enabled: boolean;
  useProviderReportedCost: boolean;
  notes: string;
}

const EMPTY_FORM: PriceForm = {
  providerId: "",
  modelId: "",
  upstreamId: "",
  inputPerMtok: "",
  outputPerMtok: "",
  cachedInputPerMtok: "",
  cacheWritePerMtok: "",
  reasoningPerMtok: "",
  creditMultiplier: "1",
  otherPrices: {},
  pricingSource: "",
  lastVerifiedAt: "",
  enabled: true,
  useProviderReportedCost: false,
  notes: "",
};

function dateLabel(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}

function dateTimeLabel(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

/** Compact USD figure for tables; the exact string stays in the title. */
function usd(value: string | null): string {
  if (!value) return "—";
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return value;
  return `$${parsed.toFixed(parsed === 0 ? 2 : 6)}`;
}

function price(value: string | null): string {
  if (!value) return "—";
  const parsed = Number(value);
  return Number.isFinite(parsed) ? `$${parsed.toFixed(parsed < 1 ? 4 : 2)}` : value;
}

/**
 * A plain decimal literal. This is only a fast guard so a typo is refused
 * before a request is made; the server validates and bounds every value again.
 */
const DECIMAL_INPUT_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const isDecimalInput = (value: string | null | undefined): boolean => DECIMAL_INPUT_RE.test(String(value ?? "").trim());

function credits(value: string | null): string {
  if (!value) return "—";
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed.toFixed(6).replace(/0+$/, "").replace(/\.$/, "") || "0" : value;
}

export function PricingTab() {
  const t = useAdminT();
  const [data, setData] = React.useState<PricingResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [form, setForm] = React.useState<PriceForm>(EMPTY_FORM);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [settings, setSettings] = React.useState<BillingSettingsView | null>(null);
  const [savingSettings, setSavingSettings] = React.useState(false);
  const [policyDrafts, setPolicyDrafts] = React.useState<Record<string, ProviderPolicy>>({});
  const [usage, setUsage] = React.useState<UsageResponse | null>(null);
  const [usageLoading, setUsageLoading] = React.useState(false);
  const [settlementFilter, setSettlementFilter] = React.useState("");
  const [unpricedQuery, setUnpricedQuery] = React.useState("");

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await apiFetch<PricingResponse>("/api/admin/pricing");
      setData(response);
      setSettings(response.settings);
      const drafts: Record<string, ProviderPolicy> = {};
      for (const provider of response.providers) {
        const existing = response.policies.find((policy) => policy.providerId === provider.id);
        drafts[provider.id] = existing ?? {
          providerId: provider.id,
          providerName: provider.name,
          missingUsagePolicy: null,
          priceAdjustmentPercent: "0.000",
          minRequestCredits: null,
          notes: null,
        };
      }
      setPolicyDrafts(drafts);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("error.generic"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  const loadUsage = React.useCallback(async () => {
    setUsageLoading(true);
    try {
      const query = new URLSearchParams({ days: "30", limit: "100" });
      if (settlementFilter) query.set("settlement", settlementFilter);
      setUsage(await apiFetch<UsageResponse>(`/api/admin/pricing/usage?${query.toString()}`));
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : t("error.generic"));
    } finally {
      setUsageLoading(false);
    }
  }, [settlementFilter, t]);

  React.useEffect(() => {
    void load();
  }, [load]);

  React.useEffect(() => {
    void loadUsage();
  }, [loadUsage]);

  const unpriced = React.useMemo(() => {
    const all = data?.unpricedModels ?? [];
    const query = unpricedQuery.trim().toLowerCase();
    if (!query) return all;
    return all.filter((model) =>
      [model.displayName, model.upstreamId, model.providerName, model.providerId].some((value) =>
        value?.toLowerCase().includes(query),
      ),
    );
  }, [data, unpricedQuery]);

  const startEdit = (entry: PricingEntry) => {
    setEditingId(entry.id);
    setForm({
      providerId: entry.providerId,
      modelId: entry.modelId ?? "",
      upstreamId: entry.upstreamId,
      inputPerMtok: entry.inputPerMtok ?? "",
      outputPerMtok: entry.outputPerMtok ?? "",
      cachedInputPerMtok: entry.cachedInputPerMtok ?? "",
      cacheWritePerMtok: entry.cacheWritePerMtok ?? "",
      reasoningPerMtok: entry.reasoningPerMtok ?? "",
      creditMultiplier: entry.creditMultiplier ?? "1",
      otherPrices: entry.otherPrices ?? {},
      pricingSource: entry.pricingSource,
      lastVerifiedAt: entry.lastVerifiedAt ? entry.lastVerifiedAt.slice(0, 10) : "",
      enabled: entry.enabled,
      useProviderReportedCost: entry.useProviderReportedCost,
      notes: entry.notes ?? "",
    });
  };

  const startFromModel = (model: UnpricedModel) => {
    setEditingId(null);
    setForm({
      ...EMPTY_FORM,
      providerId: model.providerId,
      modelId: model.modelId,
      upstreamId: model.upstreamId,
      // Provenance is the administrator's statement: the source and the date
      // the price was last checked are never pre-filled with invented values.
    });
  };

  const submit = async () => {
    const priceFields: [string, string, boolean][] = [
      [t("admin.pricingInput"), form.inputPerMtok, true],
      [t("admin.pricingOutput"), form.outputPerMtok, true],
      [t("admin.pricingCached"), form.cachedInputPerMtok, false],
      [t("admin.pricingCacheWrite"), form.cacheWritePerMtok, false],
      [t("admin.pricingReasoning"), form.reasoningPerMtok, false],
      [t("admin.pricingMultiplier"), form.creditMultiplier, true],
    ];
    const invalid = priceFields.find(([, value, required]) =>
      required ? !isDecimalInput(value) : value.trim() !== "" && !isDecimalInput(value),
    );
    if (invalid) {
      toast.error(t("admin.pricingInvalidNumber", { field: invalid[0] }));
      return;
    }
    setSaving(true);
    try {
      const body = {
        providerId: form.providerId,
        modelId: form.modelId || null,
        upstreamId: form.upstreamId,
        inputPerMtok: form.inputPerMtok,
        outputPerMtok: form.outputPerMtok,
        cachedInputPerMtok: form.cachedInputPerMtok || null,
        cacheWritePerMtok: form.cacheWritePerMtok || null,
        reasoningPerMtok: form.reasoningPerMtok || null,
        creditMultiplier: form.creditMultiplier || "1",
        otherPrices: form.otherPrices,
        pricingSource: form.pricingSource,
        lastVerifiedAt: form.lastVerifiedAt ? new Date(`${form.lastVerifiedAt}T00:00:00Z`).toISOString() : null,
        enabled: form.enabled,
        useProviderReportedCost: form.useProviderReportedCost,
        notes: form.notes || null,
      };
      await apiFetch(editingId ? `/api/admin/pricing/${editingId}` : "/api/admin/pricing", {
        method: editingId ? "PATCH" : "POST",
        body,
      });
      toast.success(editingId ? t("admin.pricingUpdated") : t("admin.pricingCreated"));
      setEditingId(null);
      setForm(EMPTY_FORM);
      await load();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : t("error.generic"));
    } finally {
      setSaving(false);
    }
  };

  const toggleEnabled = async (entry: PricingEntry, enabled: boolean) => {
    try {
      await apiFetch(`/api/admin/pricing/${entry.id}`, {
        method: "PATCH",
        body: {
          providerId: entry.providerId,
          modelId: entry.modelId,
          upstreamId: entry.upstreamId,
          inputPerMtok: entry.inputPerMtok,
          outputPerMtok: entry.outputPerMtok,
          cachedInputPerMtok: entry.cachedInputPerMtok,
          cacheWritePerMtok: entry.cacheWritePerMtok,
          reasoningPerMtok: entry.reasoningPerMtok,
          creditMultiplier: entry.creditMultiplier ?? "1",
          otherPrices: entry.otherPrices,
          pricingSource: entry.pricingSource,
          lastVerifiedAt: entry.lastVerifiedAt,
          enabled,
          useProviderReportedCost: entry.useProviderReportedCost,
          notes: entry.notes,
        },
      });
      toast.success(enabled ? t("admin.pricingEnabledToast") : t("admin.pricingDisabledToast"));
      await load();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : t("error.generic"));
    }
  };

  const remove = async (entry: PricingEntry) => {
    // A model without a price cannot be billed, so its requests are refused.
    if (!window.confirm(t("admin.pricingDeleteConfirm"))) return;
    try {
      await apiFetch(`/api/admin/pricing/${entry.id}`, { method: "DELETE" });
      toast.success(t("admin.pricingDeleted"));
      await load();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : t("error.generic"));
    }
  };

  const saveSettings = async () => {
    if (!settings) return;
    const numericFields: [string, string][] = [
      [t("admin.pricingCreditsPerUsd"), settings.creditsPerUsd],
      [t("admin.pricingMargin"), settings.marginPercent],
      [t("admin.pricingQuantum"), settings.creditQuantum],
      [t("admin.pricingMinRequest"), settings.minRequestCredits],
      [t("admin.pricingCharsPerToken"), settings.estimateCharsPerToken],
    ];
    const invalid = numericFields.find(([, value]) => !isDecimalInput(value));
    if (invalid) {
      toast.error(t("admin.pricingInvalidNumber", { field: invalid[0] }));
      return;
    }
    setSavingSettings(true);
    try {
      await apiFetch("/api/admin/pricing/settings", {
        method: "PATCH",
        body: {
          creditsPerUsd: settings.creditsPerUsd,
          billingMarginPercent: settings.marginPercent,
          billingCreditQuantum: settings.creditQuantum,
          billingMinRequestCredits: settings.minRequestCredits,
          billingMissingUsagePolicy: settings.missingUsagePolicy,
          billingEstimateCharsPerToken: settings.estimateCharsPerToken,
        },
      });
      toast.success(t("admin.pricingSettingsSaved"));
      await load();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : t("error.generic"));
    } finally {
      setSavingSettings(false);
    }
  };

  const savePolicy = async (providerId: string) => {
    const draft = policyDrafts[providerId];
    if (!draft) return;
    const invalid = (
      [
        [t("admin.pricingAdjustment"), draft.priceAdjustmentPercent],
        [t("admin.pricingMinRequest"), draft.minRequestCredits],
      ] as [string, string | null][]
    ).find(([, value]) => value !== null && value.trim() !== "" && !isDecimalInput(value));
    if (invalid) {
      toast.error(t("admin.pricingInvalidNumber", { field: invalid[0] }));
      return;
    }
    try {
      await apiFetch(`/api/admin/pricing/policies/${providerId}`, {
        method: "PATCH",
        body: {
          missingUsagePolicy: draft.missingUsagePolicy || null,
          priceAdjustmentPercent: draft.priceAdjustmentPercent,
          minRequestCredits: draft.minRequestCredits || null,
          notes: draft.notes,
        },
      });
      toast.success(t("admin.pricingPolicySaved"));
      await load();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : t("error.generic"));
    }
  };

  if (loading && !data) {
    return (
      <div className="flex items-center gap-2 text-[12px] text-[var(--muted-foreground)]">
        <Loader2 className="size-4 animate-spin" />
        {t("common.loading")}
      </div>
    );
  }

  if (error && !data) {
    return (
      <section className={cn(CARD, "flex flex-col gap-3 p-4")}>
        <div className="flex items-start gap-2 text-[12.5px] text-[var(--warning)]">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </div>
        <Button size="xs" variant="secondary" className="self-start" onClick={() => void load()}>
          <RefreshCw className="size-3.5" />
          {t("admin.diagRefresh")}
        </Button>
      </section>
    );
  }

  if (!data || !settings) return null;

  return (
    <div className="flex flex-col gap-4">
      {/* Conversion, margin and fallback --------------------------------- */}
      <section className={cn(CARD, "flex flex-col gap-3 p-4")}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="flex items-center gap-2 text-[13px] font-semibold">
            <Coins className="size-4 text-[var(--primary)]" />
            {t("admin.pricingSettingsTitle")}
          </h2>
          <span className="text-[11.5px] text-[var(--muted-foreground)]">{t("admin.pricingFormula")}</span>
          <Button size="xs" variant="ghost" className="ml-auto" onClick={() => void load()} disabled={loading}>
            {loading ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
            {t("admin.diagRefresh")}
          </Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pricing-credits-per-usd">{t("admin.pricingCreditsPerUsd")}</Label>
            <Input
              id="pricing-credits-per-usd"
              inputMode="decimal"
              value={settings.creditsPerUsd}
              onChange={(event) => setSettings({ ...settings, creditsPerUsd: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pricing-margin">{t("admin.pricingMargin")}</Label>
            <Input
              id="pricing-margin"
              inputMode="decimal"
              value={settings.marginPercent}
              onChange={(event) => setSettings({ ...settings, marginPercent: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pricing-quantum">{t("admin.pricingQuantum")}</Label>
            <Input
              id="pricing-quantum"
              inputMode="decimal"
              value={settings.creditQuantum}
              onChange={(event) => setSettings({ ...settings, creditQuantum: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pricing-min-request">{t("admin.pricingMinRequest")}</Label>
            <Input
              id="pricing-min-request"
              inputMode="decimal"
              value={settings.minRequestCredits}
              onChange={(event) => setSettings({ ...settings, minRequestCredits: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pricing-policy">{t("admin.pricingMissingUsagePolicy")}</Label>
            <select
              id="pricing-policy"
              className={SELECT}
              value={settings.missingUsagePolicy}
              onChange={(event) => setSettings({ ...settings, missingUsagePolicy: event.target.value })}
            >
              {POLICIES.map((policy) => (
                <option key={policy} value={policy}>
                  {policy}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pricing-chars-per-token">{t("admin.pricingCharsPerToken")}</Label>
            <Input
              id="pricing-chars-per-token"
              inputMode="decimal"
              value={settings.estimateCharsPerToken}
              onChange={(event) => setSettings({ ...settings, estimateCharsPerToken: event.target.value })}
            />
          </div>
        </div>
        <Button size="sm" className="self-start" onClick={() => void saveSettings()} disabled={savingSettings}>
          {savingSettings ? <Loader2 className="size-4 animate-spin" /> : null}
          {t("common.save")}
        </Button>
      </section>

      {/* Registry --------------------------------------------------------- */}
      <section className={cn(CARD, "flex flex-col gap-3 p-4")}>
        <h2 className="flex items-center gap-2 text-[13px] font-semibold">
          <CheckCircle2 className="size-4 text-[var(--primary)]" />
          {t("admin.pricingRegistryTitle")}
          <Badge variant="default">{data.entries.length}</Badge>
        </h2>
        <p className="text-[11.5px] text-[var(--muted-foreground)]">{t("admin.pricingRegistryHint")}</p>

        {data.entries.length === 0 ? (
          <p className="text-[12px] text-[var(--warning)]">{t("admin.pricingRegistryEmpty")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-left text-[12px]">
              <thead className="text-[11px] uppercase tracking-wide text-[var(--faint)]">
                <tr>
                  <th className="py-1.5 pr-3">{t("admin.pricingProvider")}</th>
                  <th className="py-1.5 pr-3">{t("admin.pricingModel")}</th>
                  <th className="py-1.5 pr-3">{t("admin.pricingInput")}</th>
                  <th className="py-1.5 pr-3">{t("admin.pricingOutput")}</th>
                  <th className="py-1.5 pr-3">{t("admin.pricingMultiplier")}</th>
                  <th className="py-1.5 pr-3">{t("admin.pricingCached")}</th>
                  <th className="py-1.5 pr-3">{t("admin.pricingCacheWrite")}</th>
                  <th className="py-1.5 pr-3">{t("admin.pricingReasoning")}</th>
                  <th className="py-1.5 pr-3">{t("admin.pricingOther")}</th>
                  <th className="py-1.5 pr-3">{t("admin.pricingSource")}</th>
                  <th className="py-1.5 pr-3">{t("admin.pricingLastVerified")}</th>
                  <th className="py-1.5 pr-3">{t("admin.pricingEnabled")}</th>
                  <th className="py-1.5" />
                </tr>
              </thead>
              <tbody>
                {data.entries.map((entry) => (
                  <tr key={entry.id} className="border-t border-[var(--border)] align-top">
                    <td className="py-2 pr-3">{entry.providerName ?? entry.providerId}</td>
                    <td className="py-2 pr-3">
                      <div className="font-medium">{entry.modelName ?? entry.upstreamId}</div>
                      <div className="text-[11px] text-[var(--muted-foreground)]">{entry.upstreamId}</div>
                      {entry.useProviderReportedCost ? (
                        <Badge variant="paid" className="mt-1">
                          {t("admin.pricingProviderCostBadge")}
                        </Badge>
                      ) : null}
                    </td>
                    <td className="py-2 pr-3 tabular-nums" title={entry.inputPerMtok ?? ""}>
                      {price(entry.inputPerMtok)}
                    </td>
                    <td className="py-2 pr-3 tabular-nums" title={entry.outputPerMtok ?? ""}>
                      {price(entry.outputPerMtok)}
                    </td>
                    <td className="py-2 pr-3 tabular-nums" title={entry.creditMultiplier ?? ""}>
                      ×{entry.creditMultiplier ?? "1.000"}
                    </td>
                    <td className="py-2 pr-3 tabular-nums">{price(entry.cachedInputPerMtok)}</td>
                    <td className="py-2 pr-3 tabular-nums">{price(entry.cacheWritePerMtok)}</td>
                    <td className="py-2 pr-3 tabular-nums">{price(entry.reasoningPerMtok)}</td>
                    <td className="py-2 pr-3 text-[11px] text-[var(--muted-foreground)]">
                      {Object.entries(entry.otherPrices)
                        .map(([category, value]) => `${category} ${price(value)}`)
                        .join(", ") || "—"}
                    </td>
                    <td className="py-2 pr-3">{entry.pricingSource}</td>
                    <td className="py-2 pr-3">{dateLabel(entry.lastVerifiedAt)}</td>
                    <td className="py-2 pr-3">
                      <Switch
                        checked={entry.enabled}
                        onCheckedChange={(checked) => void toggleEnabled(entry, checked)}
                        aria-label={t("admin.pricingEnabled")}
                      />
                    </td>
                    <td className="py-2">
                      <div className="flex items-center gap-1">
                        <Button size="xs" variant="ghost" onClick={() => startEdit(entry)}>
                          {t("admin.pricingEdit")}
                        </Button>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          onClick={() => void remove(entry)}
                          aria-label={t("admin.pricingDelete")}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Add / edit form */}
        <div className="mt-2 grid gap-3 rounded-[12px] border border-[var(--border)] bg-[var(--surface-1)] p-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pricing-provider">{t("admin.pricingProvider")}</Label>
            <select
              id="pricing-provider"
              className={SELECT}
              value={form.providerId}
              onChange={(event) => setForm({ ...form, providerId: event.target.value })}
            >
              <option value="">—</option>
              {data.providers.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.name ?? provider.id}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pricing-upstream">{t("admin.pricingUpstreamId")}</Label>
            <Input
              id="pricing-upstream"
              value={form.upstreamId}
              onChange={(event) => setForm({ ...form, upstreamId: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pricing-input">{t("admin.pricingInput")}</Label>
            <Input
              id="pricing-input"
              inputMode="decimal"
              value={form.inputPerMtok}
              onChange={(event) => setForm({ ...form, inputPerMtok: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pricing-output">{t("admin.pricingOutput")}</Label>
            <Input
              id="pricing-output"
              inputMode="decimal"
              value={form.outputPerMtok}
              onChange={(event) => setForm({ ...form, outputPerMtok: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pricing-cached">{t("admin.pricingCached")}</Label>
            <Input
              id="pricing-cached"
              inputMode="decimal"
              value={form.cachedInputPerMtok}
              onChange={(event) => setForm({ ...form, cachedInputPerMtok: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pricing-cache-write">{t("admin.pricingCacheWrite")}</Label>
            <Input
              id="pricing-cache-write"
              inputMode="decimal"
              value={form.cacheWritePerMtok}
              onChange={(event) => setForm({ ...form, cacheWritePerMtok: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pricing-reasoning">{t("admin.pricingReasoning")}</Label>
            <Input
              id="pricing-reasoning"
              inputMode="decimal"
              value={form.reasoningPerMtok}
              onChange={(event) => setForm({ ...form, reasoningPerMtok: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pricing-multiplier">{t("admin.pricingMultiplier")}</Label>
            <Input
              id="pricing-multiplier"
              inputMode="decimal"
              value={form.creditMultiplier}
              onChange={(event) => setForm({ ...form, creditMultiplier: event.target.value })}
            />
            <span className="text-[11px] text-[var(--muted-foreground)]">{t("admin.pricingMultiplierHint")}</span>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pricing-source">{t("admin.pricingSource")}</Label>
            <Input
              id="pricing-source"
              value={form.pricingSource}
              placeholder="provider_pricing_page"
              onChange={(event) => setForm({ ...form, pricingSource: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pricing-verified">{t("admin.pricingLastVerified")}</Label>
            <Input
              id="pricing-verified"
              type="date"
              value={form.lastVerifiedAt}
              onChange={(event) => setForm({ ...form, lastVerifiedAt: event.target.value })}
            />
          </div>
          <label className="flex items-center gap-2 text-[12.5px]">
            <Switch
              checked={form.enabled}
              onCheckedChange={(checked) => setForm({ ...form, enabled: checked })}
              aria-label={t("admin.pricingEnabled")}
            />
            {t("admin.pricingEnabled")}
          </label>
          <label className="flex items-center gap-2 text-[12.5px]">
            <Switch
              checked={form.useProviderReportedCost}
              onCheckedChange={(checked) => setForm({ ...form, useProviderReportedCost: checked })}
              aria-label={t("admin.pricingProviderCost")}
            />
            {t("admin.pricingProviderCost")}
          </label>
          <div className="flex items-end gap-2 lg:col-span-2">
            <Button size="sm" onClick={() => void submit()} disabled={saving}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
              {editingId ? t("admin.pricingSaveChanges") : t("admin.pricingAdd")}
            </Button>
            {editingId ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setEditingId(null);
                  setForm(EMPTY_FORM);
                }}
              >
                {t("common.cancel")}
              </Button>
            ) : null}
          </div>
        </div>

        {data.unpricedModels.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <h3 className="text-[12px] font-semibold text-[var(--warning)]">
              {t("admin.pricingUnpricedTitle")} ({data.unpricedModels.length})
            </h3>
            <p className="text-[11.5px] text-[var(--muted-foreground)]">{t("admin.pricingUnpricedHint")}</p>
            <Input
              id="pricing-unpriced-search"
              className="max-w-xs"
              value={unpricedQuery}
              placeholder={t("admin.pricingUnpricedSearch")}
              aria-label={t("admin.pricingUnpricedSearch")}
              onChange={(event) => setUnpricedQuery(event.target.value)}
            />
            <div className="flex flex-wrap gap-1.5">
              {unpriced.slice(0, 60).map((model) => (
                <Button
                  key={`${model.providerId}:${model.upstreamId}`}
                  size="xs"
                  variant="secondary"
                  onClick={() => startFromModel(model)}
                >
                  {model.providerName ?? model.providerId} · {model.displayName ?? model.upstreamId}
                </Button>
              ))}
            </div>
            {unpriced.length === 0 ? (
              <p className="text-[12px] text-[var(--muted-foreground)]">{t("admin.pricingUnpricedNoMatch")}</p>
            ) : null}
            {unpriced.length > 60 ? (
              <p className="text-[11.5px] text-[var(--muted-foreground)]">
                {t("admin.pricingUnpricedMore", { n: unpriced.length - 60 })}
              </p>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Provider policies ------------------------------------------------ */}
      <section className={cn(CARD, "flex flex-col gap-3 p-4")}>
        <h2 className="text-[13px] font-semibold">{t("admin.pricingPoliciesTitle")}</h2>
        <p className="text-[11.5px] text-[var(--muted-foreground)]">{t("admin.pricingPoliciesHint")}</p>
        <div className="flex flex-col gap-2">
          {data.providers.map((provider) => {
            const draft = policyDrafts[provider.id];
            if (!draft) return null;
            return (
              <div
                key={provider.id}
                className="grid gap-2 rounded-[12px] border border-[var(--border)] bg-[var(--surface-1)] p-2.5 sm:grid-cols-2 lg:grid-cols-4"
              >
                <div className="self-center text-[12.5px] font-medium">{provider.name ?? provider.id}</div>
                <select
                  className={SELECT}
                  value={draft.missingUsagePolicy ?? ""}
                  aria-label={t("admin.pricingMissingUsagePolicy")}
                  onChange={(event) =>
                    setPolicyDrafts({
                      ...policyDrafts,
                      [provider.id]: { ...draft, missingUsagePolicy: event.target.value || null },
                    })
                  }
                >
                  <option value="">{t("admin.pricingPolicyInherit")}</option>
                  {POLICIES.map((policy) => (
                    <option key={policy} value={policy}>
                      {policy}
                    </option>
                  ))}
                </select>
                <Input
                  inputMode="decimal"
                  value={draft.priceAdjustmentPercent}
                  aria-label={t("admin.pricingAdjustment")}
                  onChange={(event) =>
                    setPolicyDrafts({
                      ...policyDrafts,
                      [provider.id]: { ...draft, priceAdjustmentPercent: event.target.value },
                    })
                  }
                />
                <div className="flex items-center gap-2">
                  <Input
                    inputMode="decimal"
                    placeholder={t("admin.pricingMinRequest")}
                    value={draft.minRequestCredits ?? ""}
                    aria-label={t("admin.pricingMinRequest")}
                    onChange={(event) =>
                      setPolicyDrafts({
                        ...policyDrafts,
                        [provider.id]: { ...draft, minRequestCredits: event.target.value || null },
                      })
                    }
                  />
                  <Button size="xs" variant="secondary" onClick={() => void savePolicy(provider.id)}>
                    {t("common.save")}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Usage and charges ------------------------------------------------ */}
      <section className={cn(CARD, "flex flex-col gap-3 p-4")}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[13px] font-semibold">{t("admin.pricingUsageTitle")}</h2>
          <select
            className={cn(SELECT, "h-8 w-auto")}
            value={settlementFilter}
            aria-label={t("admin.pricingSettlement")}
            onChange={(event) => setSettlementFilter(event.target.value)}
          >
            <option value="">{t("admin.pricingSettlementAll")}</option>
            <option value="settled">settled</option>
            <option value="uncertain">uncertain</option>
            <option value="released">released</option>
          </select>
          <Button size="xs" variant="ghost" className="ml-auto" onClick={() => void loadUsage()} disabled={usageLoading}>
            {usageLoading ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
            {t("admin.diagRefresh")}
          </Button>
        </div>
        {usage ? (
          <>
            {usage.truncated ? (
              <p className="text-[11.5px] text-[var(--warning)]">
                {t("admin.pricingUsageTruncated", { n: usage.limit })}
              </p>
            ) : null}
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-[10px] border border-[var(--border)] bg-[var(--surface-1)] p-2.5">
                <div className="text-[11px] text-[var(--faint)]">{t("admin.pricingUsageRequests")}</div>
                <div className="text-[14px] font-semibold tabular-nums">{usage.totals.requests}</div>
                <div className="text-[11px] text-[var(--muted-foreground)]">
                  actual {usage.totals.actual} · partial {usage.totals.partial} · estimated {usage.totals.estimated}
                </div>
              </div>
              <div className="rounded-[10px] border border-[var(--border)] bg-[var(--surface-1)] p-2.5">
                <div className="text-[11px] text-[var(--faint)]">{t("admin.pricingUsageCost")}</div>
                <div className="text-[14px] font-semibold tabular-nums" title={usage.totals.costUsd}>
                  {usd(usage.totals.costUsd)}
                </div>
                <div className="text-[11px] text-[var(--muted-foreground)]" title={usage.totals.estimatedCostUsd}>
                  {t("admin.pricingUsageEstimated")} {usd(usage.totals.estimatedCostUsd)}
                </div>
              </div>
              <div className="rounded-[10px] border border-[var(--border)] bg-[var(--surface-1)] p-2.5">
                <div className="text-[11px] text-[var(--faint)]">{t("admin.pricingUsageCredits")}</div>
                <div className="text-[14px] font-semibold tabular-nums" title={usage.totals.credits}>
                  {credits(usage.totals.credits)}
                </div>
                <div className="text-[11px] text-[var(--muted-foreground)]" title={usage.totals.estimatedCredits}>
                  {t("admin.pricingUsageEstimated")} {credits(usage.totals.estimatedCredits)}
                </div>
              </div>
              <div className="rounded-[10px] border border-[var(--border)] bg-[var(--surface-1)] p-2.5">
                <div className="text-[11px] text-[var(--faint)]">{t("admin.pricingUsageUncertain")}</div>
                <div className="text-[14px] font-semibold tabular-nums">{usage.totals.uncertain}</div>
              </div>
            </div>

            {usage.byModel.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-[12px]">
                  <thead className="text-[11px] uppercase tracking-wide text-[var(--faint)]">
                    <tr>
                      <th className="py-1.5 pr-3">{t("admin.pricingModel")}</th>
                      <th className="py-1.5 pr-3">{t("admin.pricingUsageRequests")}</th>
                      <th className="py-1.5 pr-3">{t("admin.pricingUsageCost")}</th>
                      <th className="py-1.5 pr-3">{t("admin.pricingUsageCredits")}</th>
                      <th className="py-1.5 pr-3">{t("admin.pricingUsageEstimated")}</th>
                      <th className="py-1.5">{t("admin.pricingUsageUncertain")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usage.byModel.map((row) => (
                      <tr key={row.model} className="border-t border-[var(--border)]">
                        <td className="py-1.5 pr-3">{row.model}</td>
                        <td className="py-1.5 pr-3 tabular-nums">{row.requests}</td>
                        <td className="py-1.5 pr-3 tabular-nums" title={row.costUsd}>
                          {usd(row.costUsd)}
                        </td>
                        <td className="py-1.5 pr-3 tabular-nums" title={row.credits}>
                          {credits(row.credits)}
                        </td>
                        <td className="py-1.5 pr-3 tabular-nums" title={row.estimatedCredits}>
                          {credits(row.estimatedCredits)}
                        </td>
                        <td className="py-1.5 tabular-nums">{row.uncertain}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            <div className="overflow-x-auto">
              <table className="w-full min-w-[1100px] text-left text-[12px]">
                <thead className="text-[11px] uppercase tracking-wide text-[var(--faint)]">
                  <tr>
                    <th className="py-1.5 pr-3">{t("admin.pricingUsageTime")}</th>
                    <th className="py-1.5 pr-3">{t("admin.pricingModel")}</th>
                    <th className="py-1.5 pr-3">{t("admin.pricingUsageTokens")}</th>
                    <th className="py-1.5 pr-3">{t("admin.pricingUsageCost")}</th>
                    <th className="py-1.5 pr-3">{t("admin.pricingUsageCredits")}</th>
                    <th className="py-1.5 pr-3">{t("admin.pricingUsageEstimated")}</th>
                    <th className="py-1.5 pr-3">{t("admin.pricingUsageSource")}</th>
                    <th className="py-1.5 pr-3">{t("admin.pricingSettlement")}</th>
                    <th className="py-1.5">{t("admin.pricingFlags")}</th>
                  </tr>
                </thead>
                <tbody>
                  {usage.events.map((event) => (
                    <tr key={event.id} className="border-t border-[var(--border)] align-top">
                      <td className="py-1.5 pr-3 whitespace-nowrap">{dateTimeLabel(event.createdAt)}</td>
                      <td className="py-1.5 pr-3">
                        <div>{event.providerName ?? "—"}</div>
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          {event.upstreamModelId ?? event.modelName ?? "—"}
                        </div>
                      </td>
                      <td className="py-1.5 pr-3 tabular-nums">
                        {event.promptTokens} / {event.completionTokens}
                        {event.cachedTokens > 0 ? ` · c${event.cachedTokens}` : ""}
                        {event.reasoningTokens > 0 ? ` · r${event.reasoningTokens}` : ""}
                      </td>
                      <td className="py-1.5 pr-3 tabular-nums" title={event.costUsd ?? ""}>
                        {usd(event.costUsd)}
                      </td>
                      <td className="py-1.5 pr-3 tabular-nums" title={event.creditsCharged}>
                        {credits(event.creditsCharged)}
                      </td>
                      <td className="py-1.5 pr-3 tabular-nums" title={event.estimatedCredits ?? ""}>
                        {credits(event.estimatedCredits)}
                      </td>
                      <td className="py-1.5 pr-3">
                        <Badge variant={event.usageSource === "actual" ? "free" : "paid"}>
                          {event.usageSource ?? "—"}
                        </Badge>
                      </td>
                      <td className="py-1.5 pr-3">
                        <Badge variant={event.settlementStatus === "settled" ? "free" : "paid"}>
                          {event.settlementStatus ?? "—"}
                        </Badge>
                      </td>
                      <td className="py-1.5 text-[11px] text-[var(--muted-foreground)]">
                        {event.billingFlags.join(", ") || "—"}
                      </td>
                    </tr>
                  ))}
                  {usage.events.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-3 text-[var(--muted-foreground)]">
                        {t("admin.pricingUsageEmpty")}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <div className="flex items-center gap-2 text-[12px] text-[var(--muted-foreground)]">
            <Loader2 className="size-4 animate-spin" />
            {t("common.loading")}
          </div>
        )}
      </section>
    </div>
  );
}
