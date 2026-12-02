import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertCircle, Check, ChevronDown, Search } from "lucide-react";
import type { ModelOption, ProviderKind } from "@/lib/ai";
import { useTr, type UiLang } from "@/lib/i18n";
import { makeRef, parseRef } from "@/lib/providers.mjs";
import { cn } from "@/lib/utils";

type Sort = "recommended" | "price" | "newest";
/** A service a model can belong to, for group titles and typed-in IDs. */
export type PickerService = { id: string; name: string; kind: ProviderKind };
/** `group` is "suggested", "auto", or the id of the model's service. */
type Row = ModelOption & { typed?: boolean; group: string };
// Same rule as PUT /api/config.
const VALID_ID = /^[a-zA-Z0-9_./:~@-]{1,160}$/;

/** The model's own ID, without the service it belongs to. */
export const bareModel = (ref: string) => parseRef(ref)?.model ?? ref;
/** A model's name; the service it belongs to is shown beside it. */
export function modelName(m: Pick<ModelOption, "id" | "name">) {
  return m.name && m.name !== m.id ? m.name : bareModel(m.id);
}

function money(n: number) {
  if (n === 0) return "0";
  if (n < 0.1) return n.toFixed(3).replace(/0+$/, "");
  return n < 10 ? n.toFixed(2) : n.toFixed(0);
}
function priceLabel(m: ModelOption, lang: UiLang) {
  if (m.input === undefined) return "";
  if (m.input === null || m.output == null) return lang === "en" ? "Price varies by route" : "价格随路由变化";
  if (m.input === 0 && m.output === 0) return lang === "en" ? "Free" : "免费";
  // Spelled out: "$0.10 / $0.40" does not say which is which, or per what.
  return lang === "en"
    ? `Input $${money(m.input)} · Output $${money(m.output)} / M tokens`
    : `输入 $${money(m.input)} · 输出 $${money(m.output)} / 百万 token`;
}
function contextLabel(n: number) {
  return n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}K`;
}

function Tag({ tone, children }: { tone?: "live" | "warn" | "brand" | "screen" | "domestic"; children: ReactNode }) {
  return (
    <span
      className={cn(
        "rounded-[5px] px-1.5 py-px text-[12px] leading-4 font-medium",
        tone === "live"
          ? "bg-live/12 text-live"
          : tone === "warn"
            ? "bg-warn/12 text-warn"
            : tone === "brand"
              ? "bg-brand/12 text-brand"
              : tone === "screen"
                ? "bg-screen/12 text-screen"
                : tone === "domestic" ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300" : "bg-surface-2 text-muted",
      )}
    >
      {children}
    </span>
  );
}

/**
 * What to know about a model. `brief` is for the chosen model while the list
 * is closed: where it runs and what it can do, without price or context size.
 */
function ModelFacts({ m, recommended, domestic = false, brief = false }: { m: ModelOption; recommended: boolean; domestic?: boolean; brief?: boolean }) {
  const { lang, tr: t } = useTr();
  const price = brief ? "" : priceLabel(m, lang);
  return (
    <span className="flex shrink-0 flex-col items-end gap-1">
      {price && <span className="text-[12px] text-fg/80 tabular-nums">{price}</span>}
      <span className="flex flex-wrap justify-end gap-1">
        {(brief || recommended) && m.serviceName && <Tag tone={m.kind === "local" ? "live" : "brand"}>{m.serviceName}</Tag>}
        {!brief && !recommended && m.kind === "local" && <Tag tone="live">{t("本机", "Local")}</Tag>}
        {domestic ? <Tag tone="domestic">{t("国内推荐", "Mainland recommendation")}</Tag> : recommended && <Tag tone="live">{t("推荐", "Recommended")}</Tag>}
        {m.vision && <Tag>{t("看图", "Vision")}</Tag>}
        {m.reasoning === "mandatory" && <Tag tone="warn">{t("强制推理", "Always reasons")}</Tag>}
        {m.context && !brief ? (
          <Tag>{t(`上下文 ${contextLabel(m.context)}`, `${contextLabel(m.context)} context`)}</Tag>
        ) : null}
      </span>
    </span>
  );
}

export function ModelPicker({
  label,
  value,
  onChange,
  options,
  recommended,
  domestic = [],
  note,
  open,
  onOpenChange,
  errors = [],
  hideLabel = false,
  services = [],
  auto,
  bare = false,
}: {
  label: string;
  value: string;
  onChange: (id: string) => void;
  options: ModelOption[];
  /** Available models to show first, in preference order. */
  recommended: string[];
  domestic?: string[];
  note: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Services whose model lists could not be loaded. */
  errors?: { source: string; message: string }[];
  hideLabel?: boolean;
  /** Services a typed-in model ID can be sent to, in order. */
  services?: PickerService[];
  /** Offers "auto" as the first choice, with what it would pick. */
  auto?: { label: string; hint?: string };
  /** Only the list, opened by something else (no button of its own). */
  bare?: boolean;
}) {
  const { lang, tr: t } = useTr();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("recommended");
  const [activeId, setActiveId] = useState<string>();
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // The list stays mounted while it folds away.
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) return setMounted(true);
    const timer = setTimeout(() => setMounted(false), 450);
    return () => clearTimeout(timer);
  }, [open]);
  const serviceOf = (ref: string) => services.find((s) => s.id === parseRef(ref)?.id);
  // Recommendations precede the groups for individual services.
  const order = useMemo(() => {
    const ids = ["auto", "suggested", "domestic", ...services.map((s) => s.id)];
    for (const m of options) if (m.service && !ids.includes(m.service)) ids.push(m.service);
    return ids;
  }, [services, options]);
  const groupLabel = (group: string) =>
    group === "suggested"
      ? t("推荐", "Recommended")
      : group === "domestic" ? t("国内推荐", "Mainland recommendations")
      : (services.find((s) => s.id === group)?.name ?? options.find((m) => m.service === group)?.serviceName ?? group);

  const all = useMemo<Row[]>(() => options.map((m) => ({
    ...m,
    group: domestic.includes(m.id) ? "domestic" : recommended.includes(m.id) ? "suggested" : (m.service ?? parseRef(m.id)?.id ?? ""),
  })), [options, recommended, domestic]);
  const grouped = sort === "recommended" && !query.trim();
  const rows = useMemo<Row[]>(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = all.filter((m) =>
      terms.every((term) => m.id.toLowerCase().includes(term) || modelName(m).toLowerCase().includes(term)),
    );
    const rank = (id: string) => (recommended.includes(id) ? recommended.indexOf(id) : 1e9);
    const cost = (m: Row) => (m.input == null || m.output == null ? 1e9 : m.input + m.output);
    hits.sort(
      sort === "price"
        ? (a, b) => cost(a) - cost(b)
        : sort === "newest"
          ? (a, b) => (b.created ?? 0) - (a.created ?? 0)
          : (a, b) =>
              order.indexOf(a.group) - order.indexOf(b.group) ||
              rank(a.id) - rank(b.id) ||
              a.id.localeCompare(b.id),
    );
    const typed = query.trim();
    // A model ID nobody listed can still be used: one entry per service it could go to.
    const extra: Row[] =
      VALID_ID.test(typed) && typed.length >= 3
        ? services
            .map((service) => ({
              id: makeRef(service.id, typed),
              name: typed,
              typed: true,
              group: service.id,
              service: service.id,
              serviceName: service.name,
              kind: service.kind,
            }))
            .filter((row) => !all.some((m) => m.id === row.id))
        : [];
    const first: Row[] = auto && !typed ? [{ id: "auto", name: auto.label, group: "auto" }] : [];
    return [...first, ...extra, ...hits];
  }, [all, recommended, query, sort, services, order, auto?.label]);
  const activeIndex = Math.max(0, rows.findIndex((r) => r.id === activeId));
  const current =
    all.find((m) => m.id === value) ??
    (parseRef(value)
      ? { id: value, name: bareModel(value), serviceName: serviceOf(value)?.name, kind: serviceOf(value)?.kind }
      : undefined);

  const reveal = (index: number) =>
    document.getElementById(`${listId}-${index}`)?.scrollIntoView({ block: "nearest" });
  // Runs only when the list opens or closes, never while typing.
  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    setActiveId(value);
    inputRef.current?.focus();
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [open]);

  function choose(id: string) {
    onChange(id);
    onOpenChange(false);
  }

  return (
    <div className="grid gap-1.5">
      {!hideLabel && !bare && <span className="text-[15px] text-fg">{label}</span>}
      {!bare && <button
        type="button"
        aria-expanded={open}
        aria-label={`${label}: ${current ? modelName(current) : value}`}
        onClick={() => onOpenChange(!open)}
        className={cn(
          "flex min-h-11 w-full items-center gap-3 rounded-[10px] bg-surface px-3 py-2 text-left shadow-[0_0_0_1px_var(--line-strong)] transition-[box-shadow] duration-150 hover:shadow-[0_0_0_1px_color-mix(in_oklab,var(--fg)_25%,transparent)]",
          open && "shadow-focus hover:shadow-focus",
        )}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-medium text-fg">
            {value === "auto" && auto ? auto.label : current ? modelName(current) : value}
          </span>
          {value === "auto" && auto?.hint ? (
            <span className="block truncate text-[12px] text-faint">{auto.hint}</span>
          ) : (
            current &&
            modelName(current) !== bareModel(value) && (
              <span className="block truncate font-mono text-[12px] text-faint">{bareModel(value)}</span>
            )
          )}
        </span>
        {current && value !== "auto" && <ModelFacts m={current} recommended={recommended.includes(value) || domestic.includes(value)} domestic={domestic.includes(value)} brief />}
        <ChevronDown className={cn("size-4 shrink-0 text-muted transition-transform duration-300", open && "rotate-180")} />
      </button>}
      <div className="disclosure" data-open={open}>
        <div>
          {(open || mounted) && (
            <div className="mt-1 rounded-xl bg-surface dark:bg-white/[0.04] p-2 shadow-[0_0_0_1px_var(--line)]">
              {errors.length > 0 && (
                <ul className="mb-2 grid gap-1">
                  {errors.map((e) => (
                    <li key={e.source} className="flex items-start gap-1.5 rounded-lg bg-warn/8 px-2.5 py-1.5 text-[13px] leading-5 text-warn">
                      <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
                      <span>
                        <span className="font-medium">{e.source}</span>
                        {t("：", ": ")}
                        {e.message}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex gap-2">
                <label className="relative min-w-0 flex-1">
                  <span className="sr-only">{t("搜索模型", "Search models")}</span>
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
                  <input
                    ref={inputRef}
                    role="combobox"
                    aria-expanded
                    aria-controls={listId}
                    aria-activedescendant={rows.length ? `${listId}-${activeIndex}` : undefined}
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setActiveId(undefined);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                        e.preventDefault();
                        const step = e.key === "ArrowDown" ? 1 : -1;
                        const index = Math.min(rows.length - 1, Math.max(0, activeIndex + step));
                        if (rows[index]) {
                          setActiveId(rows[index].id);
                          reveal(index);
                        }
                      } else if (e.key === "Enter") {
                        e.preventDefault();
                        if (rows[activeIndex]) choose(rows[activeIndex].id);
                      }
                    }}
                    placeholder={t("搜索名称，或输入完整的模型 ID", "Search a name, or type a full model ID")}
                    className="h-8 w-full rounded-lg bg-surface-2 pr-2 pl-8 text-[15px] text-fg outline-none placeholder:text-faint focus-visible:shadow-focus"
                  />
                </label>
                <select
                  aria-label={t("排序", "Sort")}
                  value={sort}
                  onChange={(e) => setSort(e.target.value as Sort)}
                  className="h-8 shrink-0 rounded-lg bg-surface-2 px-2.5 text-[13px] text-fg outline-none"
                >
                  <option value="recommended">{t("按来源", "By source")}</option>
                  <option value="price">{t("价格最低", "Cheapest")}</option>
                  <option value="newest">{t("最新", "Newest")}</option>
                </select>
              </div>
              <ul id={listId} ref={listRef} role="listbox" aria-label={label} className="mt-2 max-h-72 overflow-y-auto">
                {rows.map((m, i) => (
                  <Fragment key={m.id}>
                    {grouped && !m.typed && m.group !== "auto" && (i === 0 || rows[i - 1].group !== m.group || rows[i - 1].typed) && (
                      <li role="presentation" className="px-2.5 pt-2 pb-1 text-[12px] font-semibold text-faint">
                        {groupLabel(m.group)}
                      </li>
                    )}
                    <li
                      id={`${listId}-${i}`}
                      role="option"
                      aria-selected={m.id === value}
                      data-model-id={m.id}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseMove={() => m.id !== activeId && setActiveId(m.id)}
                      onClick={() => choose(m.id)}
                      className={cn(
                        "flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 transition-colors duration-100",
                        i === activeIndex && "bg-surface-2",
                      )}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] text-fg">
                          {m.typed ? t(`用「${m.serviceName}」的模型 ID：${m.name}`, `Use ${m.serviceName} model ID: ${m.name}`) : modelName(m)}
                        </span>
                        {m.id === "auto" && auto?.hint ? (
                          <span className="block truncate text-[12px] text-faint">{auto.hint}</span>
                        ) : (
                          !m.typed &&
                          m.id !== "auto" &&
                          modelName(m) !== bareModel(m.id) && (
                            <span className="block truncate font-mono text-[12px] text-faint">{bareModel(m.id)}</span>
                          )
                        )}
                      </span>
                      {!m.typed && m.id !== "auto" && <ModelFacts m={m} recommended={m.group === "suggested" || m.group === "domestic"} domestic={m.group === "domestic"} />}
                      <Check className={cn("size-4 shrink-0 text-brand", m.id !== value && "invisible")} />
                    </li>
                  </Fragment>
                ))}
                {!rows.length && (
                  <li className="px-2.5 py-3 text-[13px] leading-5 text-muted">
                    {services.length
                      ? t(
                          "没有匹配的模型。也可以直接输入完整的模型 ID（按服务商文档里的写法）。",
                          "No match. You can also type a full model ID, as the service's documentation writes it.",
                        )
                      : t("还没有能做这件事的服务。先在上面添加一个 AI 服务。", "No service can do this yet. Add an AI service above first.")}
                  </li>
                )}
              </ul>
              <p className="mt-2 px-1 text-[13px] leading-5 text-faint">{note}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
