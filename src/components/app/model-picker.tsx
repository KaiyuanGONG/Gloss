import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertCircle, Check, ChevronDown, Search } from "lucide-react";
import type { ModelOption } from "@/lib/ai";
import { useTr, type UiLang } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type Sort = "recommended" | "price" | "newest";
type Group = "suggested" | "local" | "custom" | "anthropic" | "openrouter";
type Row = ModelOption & { typed?: boolean; group: Group };
// Same rule as PUT /api/config.
const VALID_ID = /^[a-zA-Z0-9_./:~-]{3,160}$/;
const GROUPS: Group[] = ["suggested", "local", "custom", "anthropic", "openrouter"];

/** Where a model is served from, by its ID prefix or the catalog's provider. */
export function modelSource(m: Pick<ModelOption, "id" | "provider">): Exclude<Group, "suggested"> {
  if (m.provider === "local" || m.id.startsWith("local/")) return "local";
  if (m.provider === "custom" || m.id.startsWith("custom/")) return "custom";
  if (m.provider === "anthropic" || /^claude-[a-z0-9-]+$/.test(m.id)) return "anthropic";
  return "openrouter";
}

/** A model's name without its provider prefix; the provider is shown as a tag. */
export function modelName(m: Pick<ModelOption, "id" | "name" | "provider">) {
  const source = modelSource(m);
  if (source === "local") return m.id.slice("local/".length);
  if (source === "custom") return m.id.slice("custom/".length);
  if (source === "anthropic") return m.name.replace(/\s*·\s*Anthropic (官方接口|直连)$/, "");
  return m.name;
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

function Tag({ tone, children }: { tone?: "live" | "warn" | "brand" | "screen"; children: ReactNode }) {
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
                : "bg-surface-2 text-muted",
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
function ModelFacts({ m, tested, tag, brief = false }: { m: ModelOption; tested: boolean; tag: string; brief?: boolean }) {
  const { lang, tr: t } = useTr();
  const price = brief ? "" : priceLabel(m, lang);
  const source = modelSource(m);
  return (
    <span className="flex shrink-0 flex-col items-end gap-1">
      {price && <span className="text-[12px] text-fg/80 tabular-nums">{price}</span>}
      <span className="flex flex-wrap justify-end gap-1">
        {source === "local" && <Tag tone="live">{t("本机", "Local")}</Tag>}
        {source === "custom" && <Tag tone="screen">{t("自定义", "Custom")}</Tag>}
        {source === "anthropic" && <Tag tone="brand">{t("官方接口", "Official API")}</Tag>}
        {tested && <Tag tone="live">{tag}</Tag>}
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
  tested,
  note,
  open,
  onOpenChange,
  tag,
  errors = [],
  hideLabel = false,
}: {
  label: string;
  value: string;
  onChange: (id: string) => void;
  options: ModelOption[];
  /** Benchmarked models: listed first, and shown even before the catalog loads. */
  tested: string[];
  note: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Label for the models in `tested`. */
  tag?: string;
  /** Providers whose model lists could not be loaded. */
  errors?: { source: string; message: string }[];
  hideLabel?: boolean;
}) {
  const { lang, tr: t } = useTr();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("recommended");
  const [activeId, setActiveId] = useState<string>();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  // The list stays mounted while it folds away.
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) return setMounted(true);
    const timer = setTimeout(() => setMounted(false), 450);
    return () => clearTimeout(timer);
  }, [open]);
  const testedTag = tag ?? t("已测速", "Benchmarked");
  const groupLabel: Record<Group, string> = {
    suggested: testedTag,
    local: t("本机模型", "On this computer"),
    custom: t("自定义接口", "Custom endpoint"),
    anthropic: t("Anthropic（官方接口）", "Anthropic (official API)"),
    openrouter: "OpenRouter",
  };

  const all = useMemo<Row[]>(() => {
    const known = new Set(options.map((m) => m.id));
    const rows: ModelOption[] = [
      ...options,
      ...tested.filter((id) => !known.has(id)).map((id) => ({ id, name: id })),
    ];
    return rows.map((m) => ({ ...m, group: tested.includes(m.id) ? "suggested" : modelSource(m) }));
  }, [options, tested]);
  const grouped = sort === "recommended" && !query.trim();
  const rows = useMemo<Row[]>(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = all.filter((m) =>
      terms.every((term) => m.id.toLowerCase().includes(term) || modelName(m).toLowerCase().includes(term)),
    );
    const rank = (id: string) => (tested.includes(id) ? tested.indexOf(id) : 1e9);
    const cost = (m: Row) => (m.input == null || m.output == null ? 1e9 : m.input + m.output);
    hits.sort(
      sort === "price"
        ? (a, b) => cost(a) - cost(b)
        : sort === "newest"
          ? (a, b) => (b.created ?? 0) - (a.created ?? 0)
          : (a, b) =>
              GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) ||
              rank(a.id) - rank(b.id) ||
              a.id.localeCompare(b.id),
    );
    const typed = query.trim();
    // OpenRouter IDs have a provider prefix ("google/…", "custom/…", "local/…");
    // Anthropic API IDs start with claude-.
    return VALID_ID.test(typed) &&
      (typed.includes("/") || /^claude-[a-z0-9-]+$/.test(typed)) &&
      !all.some((m) => m.id === typed)
      ? [{ id: typed, name: typed, typed: true, group: modelSource({ id: typed }) }, ...hits]
      : hits;
  }, [all, tested, query, sort]);
  const activeIndex = Math.max(0, rows.findIndex((r) => r.id === activeId));
  const current = all.find((m) => m.id === value);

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
    reveal(rows.findIndex((r) => r.id === value));
  }, [open]);

  function choose(id: string) {
    onChange(id);
    onOpenChange(false);
  }

  return (
    <div className="grid gap-1.5">
      {!hideLabel && <span className="text-[15px] text-fg">{label}</span>}
      <button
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
          <span className="block truncate text-[15px] font-medium text-fg">{current ? modelName(current) : value}</span>
          {current && modelName(current) !== value && (
            <span className="block truncate font-mono text-[12px] text-faint">{value}</span>
          )}
        </span>
        {current && <ModelFacts m={current} tested={tested.includes(value)} tag={testedTag} brief />}
        <ChevronDown className={cn("size-4 shrink-0 text-muted transition-transform duration-300", open && "rotate-180")} />
      </button>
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
                    placeholder={t("搜索名称或 ID，如 gemini、claude、deepseek", "Search a name or ID: gemini, claude, deepseek")}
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
              <ul id={listId} role="listbox" aria-label={label} className="mt-2 max-h-72 overflow-y-auto">
                {rows.map((m, i) => (
                  <Fragment key={m.id}>
                    {grouped && !m.typed && (i === 0 || rows[i - 1].group !== m.group || rows[i - 1].typed) && (
                      <li role="presentation" className="px-2.5 pt-2 pb-1 text-[12px] font-semibold text-faint">
                        {groupLabel[m.group]}
                      </li>
                    )}
                    <li
                      id={`${listId}-${i}`}
                      role="option"
                      aria-selected={m.id === value}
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
                          {m.typed ? t(`使用模型 ID：${m.id}`, `Use model ID: ${m.id}`) : modelName(m)}
                        </span>
                        {!m.typed && modelName(m) !== m.id && (
                          <span className="block truncate font-mono text-[12px] text-faint">{m.id}</span>
                        )}
                      </span>
                      {!m.typed && <ModelFacts m={m} tested={tested.includes(m.id)} tag={testedTag} />}
                      <Check className={cn("size-4 shrink-0 text-brand", m.id !== value && "invisible")} />
                    </li>
                  </Fragment>
                ))}
                {!rows.length && (
                  <li className="px-2.5 py-3 text-[13px] leading-5 text-muted">
                    {t(
                      "没有匹配的模型。也可以直接输入完整的模型 ID，例如 google/gemini-2.5-flash-lite、custom/deepseek-chat 或 local/qwen3:8b。",
                      "No match. You can also type a full model ID, e.g. google/gemini-2.5-flash-lite, custom/deepseek-chat or local/qwen3:8b.",
                    )}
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
