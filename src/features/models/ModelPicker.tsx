// models feature: ModelPicker; change its UI/flow here and keep related state/API calls in sync.
import { Check, Coins, Cpu, Lock, Route, Search } from "lucide-react";
import * as React from "react";
import { CapabilityChips } from "@/components/CapabilityChips";
import { OpenHarnexModelIcon } from "@/components/Logo";
import { ProviderIcon } from "@/components/ProviderIcon";
import { TierBadge } from "@/components/TierBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { isBundledProvider, providerDisplayName } from "@/lib/bundled";
import { modelIdentityKeys } from "@/lib/modelRoutes";
import { useT } from "@/lib/i18n";
import { buildLatestPingIndex, type LatestPingIndex } from "@/lib/ping";
import { normalizeSearchText, windowMenuItems } from "@/lib/menuWindow";
import { useSettingsStore } from "@/stores/settings";
import { effectiveTier, tierSortRank } from "@/lib/registry";
import { formatTokens } from "@/lib/tokens";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth";
import { useChatsStore } from "@/stores/chats";
import { useAllModels, useAllProviders } from "@/stores/catalog";
import { useProvidersStore } from "@/stores/providers";
import { buildCombinedRouters, isAdminPublicRouter, useRoutersStore } from "@/stores/routers";
import { useUiStore } from "@/stores/ui";
import type { AIModel, Provider } from "@/lib/types";

// Receives the precomputed index: rows no longer subscribe to the store and
// scan every ping individually.
function LatencyDot({ provider, model, pings }: { provider: Provider; model?: AIModel; pings: LatestPingIndex }) {
  const t = useT();
  const ping = pings.get(provider.id, model?.id);
  if (!ping) {
    return <span className="size-1.5 rounded-full bg-[var(--faint)] opacity-50" title={t("model.notPinged")} />;
  }
  const tone = !ping.ok
    ? "bg-[var(--destructive)]"
    : ping.latencyMs < 800
      ? "bg-[var(--success)]"
      : ping.latencyMs < 2500
        ? "bg-[var(--warning)]"
        : "bg-[var(--destructive)]";
  return (
    <span
      className={cn("size-1.5 shrink-0 rounded-full", tone, ping.ok && "status-live")}
      title={`${ping.ok ? `${ping.latencyMs}ms` : ping.message ?? "Failed"} · ${new Date(ping.at).toLocaleTimeString()}`}
    />
  );
}

export function ModelPicker() {
  const t = useT();
  const open = useUiStore((s) => s.modelPickerOpen);
  const setOpen = useUiStore((s) => s.setModelPickerOpen);
  const setView = useUiStore((s) => s.setView);
  const setAuthGateOpen = useUiStore((s) => s.setAuthGateOpen);
  const signedIn = useAuthStore((s) => s.signedIn);
  const providers = useAllProviders();
  const models = useAllModels();
  const publicRouters = useRoutersStore((s) => s.publicRouters);
  const localRouters = useRoutersStore((s) => s.localRouters);
  const combinedRouters = React.useMemo(
    () => buildCombinedRouters(publicRouters, localRouters, providers, models),
    [publicRouters, localRouters, providers, models],
  );
  const chats = useChatsStore((s) => s.chats);
  const activeChatId = useChatsStore((s) => s.activeChatId);
  const setChatModel = useChatsStore((s) => s.setChatModel);
  const chat = chats.find((c) => c.id === activeChatId);

  const enabledProviders = React.useMemo(
    () => providers.filter((p) => p.enabled).sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.order - b.order),
    [providers],
  );
  const enabledModels = React.useMemo(() => models.filter((m) => m.enabled), [models]);

  const groups = React.useMemo(() => {
    // A logical model may be served by several gateways. Show it once and let
    // the send path queue the other gateways as automatic fallbacks.
    // Free models always appear FIRST at the top of each provider group.
    const seen = new Set<string>();
    const out: {
      key: string;
      name: string;
      provider: Provider;
      userAdded: boolean;
      freeCount: number;
      paidCount: number;
      entries: { provider: Provider; model: AIModel; tierRank: number }[];
    }[] = [];
    const byName = new Map<string, (typeof out)[number]>();
    for (const provider of enabledProviders) {
      const name = providerDisplayName(provider);
      const userAdded = !isBundledProvider(provider) && !provider.managed;
      const providerModels = enabledModels
        .filter((m) => m.providerId === provider.id)
        .sort(
          (a, b) =>
            tierSortRank(effectiveTier(a, provider)) - tierSortRank(effectiveTier(b, provider)) ||
            Number(b.favorite) - Number(a.favorite) ||
            a.order - b.order,
        );
      for (const model of providerModels) {
        const identity = modelIdentityKeys(model)[0] ?? model.id;
        if (seen.has(identity)) continue;
        seen.add(identity);
        let group = byName.get(name);
        if (!group) {
          group = { key: name, name, provider, userAdded, freeCount: 0, paidCount: 0, entries: [] };
          byName.set(name, group);
          out.push(group);
        }
        const tier = effectiveTier(model, provider);
        if (tier === "free") group.freeCount += 1;
        else if (tier === "paid") group.paidCount += 1;
        group.entries.push({ provider, model, tierRank: tierSortRank(tier) });
      }
    }
    // Sort inside every merged group with free models first, and put groups
    // that have free models ahead of paid-only groups (respecting favorites).
    for (const group of out) {
      group.entries.sort(
        (a, b) =>
          a.tierRank - b.tierRank ||
          Number(b.model.favorite) - Number(a.model.favorite) ||
          a.model.order - b.model.order,
      );
    }
    out.sort(
      (a, b) =>
        Number(b.provider.favorite) - Number(a.provider.favorite) ||
        Number(b.freeCount > 0) - Number(a.freeCount > 0) ||
        a.provider.order - b.provider.order,
    );
    return out;
  }, [enabledProviders, enabledModels]);

  const fa = useSettingsStore((s) => s.settings.lang) === "fa";
  const pings = useProvidersStore((s) => s.pings);
  const pingIndex = React.useMemo(() => buildLatestPingIndex(pings), [pings]);

  // Windowed rendering: top 15 models until the user types, then at most 60
  // matches. Rendering every model at once froze phones.
  const [query, setQuery] = React.useState("");
  const [extra, setExtra] = React.useState(0);
  const deferredQuery = React.useDeferredValue(query);
  React.useEffect(() => {
    if (open) return;
    setQuery("");
    setExtra(0);
  }, [open]);
  const flatEntries = React.useMemo(
    () => groups.flatMap((group) => group.entries.map((entry) => ({ group, ...entry }))),
    [groups],
  );
  const haystacks = React.useMemo(
    () =>
      flatEntries.map(({ provider, model }) =>
        normalizeSearchText(
          `${providerDisplayName(provider)} ${provider.name} ${model.displayName} ${model.modelId} ${effectiveTier(model, provider)}`,
        ),
      ),
    [flatEntries],
  );
  const windowed = React.useMemo(
    () =>
      windowMenuItems(
        flatEntries,
        haystacks,
        deferredQuery,
        { initialCount: 15, extra, maxResults: 60 },
        (entry) => chat?.modelId === entry.model.id && chat?.providerId === entry.provider.id,
      ),
    [flatEntries, haystacks, deferredQuery, extra, chat?.modelId, chat?.providerId],
  );
  const visibleGroups = React.useMemo(() => {
    const byKey = new Map<string, { group: (typeof groups)[number]; entries: (typeof flatEntries)[number][] }>();
    for (const entry of windowed.rows) {
      const bucket = byKey.get(entry.group.key);
      if (bucket) bucket.entries.push(entry);
      else byKey.set(entry.group.key, { group: entry.group, entries: [entry] });
    }
    return [...byKey.values()];
  }, [windowed.rows]);
  const routerMatches = React.useCallback(
    (text: string) => {
      const q = normalizeSearchText(deferredQuery);
      if (!q) return true;
      const hay = normalizeSearchText(text);
      return q.split(" ").every((term) => hay.includes(term));
    },
    [deferredQuery],
  );

  const select = (providerId: string, model: AIModel) => {
    void setChatModel(providerId, model.id);
    setOpen(false);
  };

  const adminNativeRouters = React.useMemo(
    () => combinedRouters.filter((r) => isAdminPublicRouter(r)),
    [combinedRouters],
  );
  const userRouters = React.useMemo(
    () => combinedRouters.filter((r) => !isAdminPublicRouter(r)),
    [combinedRouters],
  );
  const hasOpenHarnexGroup = groups.some((g) => g.name === "OpenHarnex");
  const visibleUserRouters = userRouters.filter((r) => routerMatches(`router ${r.name} ${r.providerName}`));
  const visibleAdminRouters = adminNativeRouters.filter((r) => routerMatches(`OpenHarnex ${r.name}`));
  const nothingFound =
    windowed.searching &&
    windowed.rows.length === 0 &&
    visibleUserRouters.length === 0 &&
    visibleAdminRouters.length === 0;

  const renderAdminNativeRouterItem = (router: (typeof adminNativeRouters)[number]) => {
    const empty = router.activeMemberCount === 0;
    const active = chat?.modelId === router.selectionId;
    return (
      <CommandItem
        key={router.id}
        value={`OpenHarnex ${router.name}`}
        onSelect={() => {
          if (empty) return;
          void setChatModel("router", router.selectionId);
          setOpen(false);
        }}
        disabled={empty}
        className={cn("gap-2.5 rounded-[10px] py-2", empty && "opacity-60")}
        aria-current={active}
      >
        <OpenHarnexModelIcon size={26} variant="tile" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[12.5px] font-medium text-foreground">
              {router.name}
            </span>
          </span>
          <span className="text-[10.5px] text-[var(--faint)]">OpenHarnex</span>
        </span>
        {active ? <Check className="size-3.5 text-[var(--primary)]" /> : null}
      </CommandItem>
    );
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent frame className="gap-0 p-0 sm:w-[min(640px,calc(100vw-2rem))]" hideClose>
        <DialogHeader className="border-b border-[var(--border)] px-4 py-3 pr-12">
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <Cpu className="size-4 text-[var(--primary)]" />
            {t("models.pickerTitle")}
          </DialogTitle>
          <DialogDescription className="sr-only">{t("models.pickerTitle")}</DialogDescription>
        </DialogHeader>

        {!signedIn ? (
          <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
            <span className="grid size-11 place-items-center rounded-[14px] border border-[var(--border)] bg-[var(--surface-2)]">
              <Lock className="size-5 text-[var(--primary)]" />
            </span>
            <p className="text-[14px] font-medium">{t("auth.signInToUnlockTitle")}</p>
            <p className="max-w-[360px] text-[12.5px] text-[var(--muted-foreground)]">
              {t("auth.signInToUnlockDesc")}
            </p>
            <Button
              size="sm"
              onClick={() => {
                setOpen(false);
                setAuthGateOpen(true);
              }}
            >
              <Coins className="size-3.5" />
              {t("auth.signInGetCredits")}
            </Button>
          </div>
        ) : groups.length === 0 && combinedRouters.length === 0 ? (
          <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
            <span className="grid size-11 place-items-center rounded-[14px] border border-[var(--border)] bg-[var(--surface-2)]">
              <Cpu className="size-5 text-[var(--faint)]" />
            </span>
            <p className="text-[13px] text-[var(--muted-foreground)]">{t("models.noProviders")}</p>
            <Button
              size="sm"
              onClick={() => {
                setOpen(false);
                setView("providers");
              }}
            >
              {t("providers.add")}
            </Button>
          </div>
        ) : (
          <Command shouldFilter={false} className="bg-transparent">
            <CommandInput
              value={query}
              onValueChange={setQuery}
              placeholder={t("models.pickerSearch")}
              aria-label={t("models.pickerSearch")}
            />
            <CommandList className="max-h-[min(56vh,480px)]">
              {nothingFound ? (
                <p className="px-3 py-8 text-center text-[12.5px] text-[var(--faint)]" role="status">
                  {fa ? "مدلی پیدا نشد" : "No models found"}
                </p>
              ) : null}
              {visibleUserRouters.length > 0 ? (
                <CommandGroup heading={t("router.section")}>
                  {visibleUserRouters.map((router) => {
                    const empty = router.activeMemberCount === 0;
                    const active = chat?.modelId === router.selectionId;
                    return (
                      <CommandItem
                        key={router.id}
                        value={`router ${router.name} ${router.providerName}`}
                        onSelect={() => {
                          if (empty) return;
                          void setChatModel("router", router.selectionId);
                          setOpen(false);
                        }}
                        disabled={empty}
                        className={cn("gap-2.5 rounded-[10px] py-2", empty && "opacity-60")}
                        aria-current={active}
                      >
                        <span className="grid size-[26px] shrink-0 place-items-center rounded-[8px] border border-[var(--border)] bg-[var(--primary)]/10 text-[var(--primary)]">
                          <Route className="size-3.5" />
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate text-[12.5px] font-medium text-foreground">
                              {router.name}
                            </span>
                            <Badge variant="primary">{t("router.badge")}</Badge>
                          </span>
                          <span className="text-[10.5px] text-[var(--faint)]">
                            {empty
                              ? t("router.disabledEmpty")
                              : t("router.activeCount", { n: router.activeMemberCount })}
                          </span>
                        </span>
                        {active ? <Check className="size-3.5 text-[var(--primary)]" /> : null}
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
              ) : null}
              {visibleAdminRouters.length > 0 && !hasOpenHarnexGroup ? (
                <CommandGroup heading="OpenHarnex">
                  {visibleAdminRouters.map(renderAdminNativeRouterItem)}
                </CommandGroup>
              ) : null}
              {visibleGroups.map(({ group, entries }) => {
                const tierParts: string[] = [];
                if (group.freeCount > 0) tierParts.push(`${group.freeCount} ${t("models.free")}`);
                if (group.paidCount > 0) tierParts.push(`${group.paidCount} ${t("models.paid")}`);
                const heading =
                  group.userAdded && tierParts.length > 0
                    ? `${group.name} · ${tierParts.join(" · ")}`
                    : group.name;
                return (
                <CommandGroup key={group.key} heading={heading}>
                  {group.name === "OpenHarnex" && visibleAdminRouters.length > 0
                    ? visibleAdminRouters.map(renderAdminNativeRouterItem)
                    : null}
                  {entries.map(({ provider, model }) => {
                    const tier = effectiveTier(model, provider);
                    const active = chat?.modelId === model.id && chat?.providerId === provider.id;
                    const label = providerDisplayName(provider);
                    return (
                      <CommandItem
                        key={model.id}
                        value={`${label} ${model.displayName} ${model.modelId}`}
                        onSelect={() => (model.locked ? undefined : select(provider.id, model))}
                        disabled={model.locked}
                        className={cn("gap-2.5 rounded-[10px] py-2", model.locked && "opacity-60")}
                        aria-current={active}
                      >
                        <ProviderIcon
                          icon={model.icon ?? provider.icon}
                          name={isBundledProvider(provider) ? label : provider.name}
                          color={provider.color}
                          baseUrl={provider.baseUrl}
                          size={26}
                        />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate text-[12.5px] font-medium text-foreground">
                              {model.displayName}
                            </span>
                            {model.locked ? (
                              <Badge variant="primary">{t("models.paid")}</Badge>
                            ) : (
                              <TierBadge tier={tier} />
                            )}
                            {model.favorite ? <Badge variant="primary">★</Badge> : null}
                          </span>
                          <span className="flex min-w-0 items-center gap-2 text-[10.5px] text-[var(--faint)]">
                            <span className="truncate font-mono">{model.modelId}</span>
                            {model.contextWindow ? <span>· {formatTokens(model.contextWindow)} ctx</span> : null}
                          </span>
                        </span>
                        <CapabilityChips capabilities={model.capabilities} max={3} />
                        <LatencyDot provider={provider} model={model} pings={pingIndex} />
                        {active ? <Check className="size-3.5 text-[var(--primary)]" /> : null}
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
                );
              })}
              {windowed.hidden > 0 ? (
                windowed.searching ? (
                  <p className="px-3 pb-2 pt-1 text-center text-[11px] text-[var(--faint)]" role="status">
                    {fa
                      ? `${windowed.rows.length} از ${windowed.total} نتیجه نمایش داده شد؛ جستجو را دقیق‌تر کنید`
                      : `Showing ${windowed.rows.length} of ${windowed.total}. Refine your search`}
                  </p>
                ) : (
                  <button
                    type="button"
                    onClick={() => setExtra((value) => value + 40)}
                    className="mx-1 mb-1 flex min-h-10 w-[calc(100%-0.5rem)] items-center justify-center rounded-[10px] text-[12px] font-medium text-[var(--muted-foreground)] transition-colors hover:bg-[var(--surface-2)] hover:text-foreground"
                  >
                    {fa
                      ? `نمایش مدل‌های بیشتر (${windowed.hidden} مدل دیگر) · یا جستجو کنید`
                      : `Show more (${windowed.hidden} more) · or type to search`}
                  </button>
                )
              ) : null}
            </CommandList>
            <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] px-3 py-2">
              <span className="inline-flex items-center gap-1.5 text-[10.5px] text-[var(--faint)]">
                <Search className="size-3" />
                {t("palette.hint")}
              </span>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  setOpen(false);
                  setView("providers");
                }}
              >
                {t("models.manage")}
              </Button>
            </div>
          </Command>
        )}
      </DialogContent>
    </Dialog>
  );
}
