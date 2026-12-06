import { useEffect, useId, useState, type ReactNode } from "react";
import { ArrowLeft, Check, ChevronRight, Ellipsis, LoaderCircle, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Callout, Group, Row } from "@/components/ui/form-list";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "./confirm-dialog";
import type { ModelCatalog, Provider, ProviderCaps, ProviderDefaults, ProviderKind } from "@/lib/ai";
import { useTr } from "@/lib/i18n";
import { PRESETS } from "@/lib/providers.mjs";
import {
  CAPS,
  activateInvitation,
  capsOfProvider,
  checkService,
  createService,
  deleteService,
  updateService,
  type CheckResult,
  type Slot,
} from "@/lib/providers-client";
import { useGlossStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { enCount } from "@/lib/count.mjs";

type T = (zh: string, en: string) => string;
type Preset = (typeof PRESETS)[number];
const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
// The online version talks to services straight from the browser, and keeps keys in it.
const isWebOnly = import.meta.env.VITE_WEB_ONLY === "1";
const keyKept = (t: T) => (isWebOnly ? t("只保存在这个浏览器里。", "Kept in this browser only.") : t("只保存在这台电脑上。", "Kept on this computer only."));

/** What a check found, in a sentence. */
function checkSummary(result: CheckResult, t: T, lang: "zh" | "en") {
  if (!result.ok)
    return result.code === "auth"
      ? t("密钥无效", "The key is not valid")
      : result.code === "network"
        ? t("连不上，检查网络或代理", "Cannot connect. Check your network or proxy")
        : result.message;
  if (result.noList) return t("这个服务不提供模型列表，请手动填写模型 ID", "This service has no model list. Enter model IDs by hand");
  const caps = CAPS.filter((c) => result.caps[c.cap]).map((c) => (lang === "en" ? c.en.toLowerCase() : c.zh));
  return t(
    `连接成功 · ${result.models} 个模型${caps.length ? ` · 能做：${caps.join("、")}` : ""}`,
    `Connected · ${enCount(result.models, "model")}${caps.length ? ` · can do: ${caps.join(", ")}` : ""}`,
  );
}

/** Privacy mode keeps cloud services unasked, so their Check waits until it is off. */
const useCheckBlocked = (kind: ProviderKind) => useGlossStore((s) => !!s.config?.privacy) && kind !== "local";
function CheckBlocked() {
  const { tr: t } = useTr();
  return (
    <span data-check-blocked className="text-[13px] leading-5 text-muted">
      {t("隐私模式开启时不检测云端服务。要检测，先在「隐私」里关掉隐私模式。", "Privacy mode is on, so cloud services are not checked. Turn it off under Privacy to check this one.")}
    </span>
  );
}

function CheckLine({ result }: { result: CheckResult | null }) {
  const { lang, tr: t } = useTr();
  if (!result) return null;
  const tone = !result.ok ? "text-danger" : result.noList ? "text-muted" : "text-live";
  return (
    <p role="status" data-check-result={result.ok ? (result.noList ? "nolist" : "ok") : result.code} className={cn("text-[13px] leading-5", tone)}>
      {checkSummary(result, t, lang)}
    </p>
  );
}

/** Capability tags of a service: Text / Vision / Speech / Embeddings. */
export function CapTags({ provider }: { provider: Provider }) {
  const { lang } = useTr();
  return (
    <span className="flex flex-wrap gap-1">
      {capsOfProvider(provider).map((c) => (
        <span key={c.cap} data-cap={c.cap} className="rounded-[5px] bg-surface-2 px-1.5 py-px text-[12px] leading-4 font-medium text-muted">
          {lang === "en" ? c.en : c.zh}
        </span>
      ))}
    </span>
  );
}

/**
 * What the service can do and which model it uses for each: a tick per
 * capability, and a model ID (suggested from the service's list) for the
 * ticked ones.
 */
function ModelSlots({
  caps,
  defaults,
  lists,
  onCaps,
  onDefaults,
}: {
  caps: ProviderCaps;
  defaults: ProviderDefaults;
  lists?: Record<Slot, string[]>;
  onCaps: (caps: ProviderCaps) => void;
  onDefaults: (defaults: ProviderDefaults) => void;
}) {
  const { lang, tr: t } = useTr();
  const id = useId();
  const labels: Record<Slot, [string, string, string, string]> = {
    chat: ["文字模型", "Text model", "翻译、回答和笔记用它。必填。", "Used for translation, answers and notes. Required."],
    vision: ["看图模型", "Vision model", "读共享的画面用它。", "Reads the shared screen."],
    stt: ["听写模型", "Speech model", "把声音变成文字。", "Turns speech into text."],
    embed: ["向量模型", "Embedding model", "让资料搜索更准。", "Makes document search more accurate."],
  };
  return (
    <>
      <Row
        stack
        label={t("这个服务能做什么", "What this service can do")}
        hint={t("按服务商实际提供的勾选；没勾的不会交给它。", "Tick what the service really offers; unticked jobs are never sent to it.")}
      >
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {CAPS.map((c) => (
            <label key={c.cap} className="flex h-8 cursor-pointer items-center gap-1.5 text-[15px] text-fg">
              <input
                type="checkbox"
                data-cap-toggle={c.cap}
                className="size-4 accent-[var(--brand)]"
                checked={caps[c.cap]}
                // Every service has a text model.
                disabled={c.cap === "text"}
                onChange={(e) => onCaps({ ...caps, [c.cap]: e.target.checked })}
              />
              {lang === "en" ? c.en : c.zh}
            </label>
          ))}
        </div>
      </Row>
      {CAPS.filter((c) => caps[c.cap]).map((c) => {
        const [zh, en, hintZh, hintEn] = labels[c.slot];
        const options = lists?.[c.slot] ?? [];
        return (
          <Row key={c.slot} stack label={t(zh, en)} hint={t(hintZh, hintEn)}>
            <Input
              data-slot={c.slot}
              aria-label={t(zh, en)}
              list={`${id}-${c.slot}`}
              value={defaults[c.slot] ?? ""}
              spellCheck={false}
              autoComplete="off"
              placeholder={options.length ? t("从列表里选，或输入模型 ID", "Pick from the list, or type a model ID") : t("输入模型 ID", "Type a model ID")}
              onChange={(e) => onDefaults({ ...defaults, [c.slot]: e.target.value.trim() })}
            />
            <datalist id={`${id}-${c.slot}`}>
              {options.slice(0, 400).map((model) => (
                <option key={model} value={model} />
              ))}
            </datalist>
          </Row>
        );
      })}
    </>
  );
}

/** Only the models of capabilities that are ticked are kept. */
const keptDefaults = (defaults: ProviderDefaults, caps: ProviderCaps): ProviderDefaults =>
  Object.fromEntries(CAPS.filter((c) => caps[c.cap] && defaults[c.slot]).map((c) => [c.slot, defaults[c.slot]]));

/** A folded "Advanced" part of a form. */
function Advanced({ children, open: initial = false }: { children: ReactNode; open?: boolean }) {
  const { tr: t } = useTr();
  const [open, setOpen] = useState(initial);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex h-8 items-center gap-1 rounded-md px-1 text-[13px] font-medium text-muted outline-none hover:text-fg focus-visible:shadow-focus"
      >
        <ChevronRight className={cn("size-3.5 transition-transform duration-200", open && "rotate-90")} />
        {t("高级", "Advanced")}
      </button>
      <div className="disclosure" data-open={open}>
        <div>
          <div className="grid gap-3 pt-2">{children}</div>
        </div>
      </div>
    </div>
  );
}

const STEPS: [string, string][] = [
  ["选服务", "Choose"],
  ["连接", "Connect"],
  ["选模型", "Models"],
];
function StepDots({ step }: { step: number }) {
  const { tr: t } = useTr();
  return (
    <ol className="flex items-center gap-2 text-[13px]" aria-label={t("步骤", "Steps")}>
      {STEPS.map(([zh, en], i) => (
        <li key={en} aria-current={i === step ? "step" : undefined} className={cn("flex items-center gap-1.5", i === step ? "font-medium text-fg" : "text-faint")}>
          <span className={cn("flex size-5 items-center justify-center rounded-full text-[12px]", i < step ? "bg-live/15 text-live" : i === step ? "bg-brand-fill text-brand-fg" : "bg-surface-2")}>
            {i < step ? <Check className="size-3" /> : i + 1}
          </span>
          {t(zh, en)}
          {i < STEPS.length - 1 && <span className="mx-1 h-px w-4 bg-line-strong" />}
        </li>
      ))}
    </ol>
  );
}

/**
 * Adding a service in three steps: choose it, paste the key and check the
 * connection (only its model list is asked for), choose its default models.
 */
export function AddService({ onDone, onCancel }: { onDone: (id: string) => void; onCancel?: () => void }) {
  const { lang, tr: t } = useTr();
  const added = useGlossStore((s) => s.config?.providers ?? []);
  const [step, setStep] = useState(0);
  const [preset, setPreset] = useState<Preset | null>(null);
  const [invite, setInvite] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [key, setKey] = useState("");
  const [result, setResult] = useState<CheckResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [caps, setCaps] = useState<ProviderCaps>({ text: true, vision: false, stt: false, embed: false });
  const [defaults, setDefaults] = useState<ProviderDefaults>({});
  const kind: ProviderKind = preset?.kind ?? "openai";
  let inviteHost = "";
  if (invite?.trim().match(/^https?:\/\//i)) {
    try { inviteHost = new URL(invite.trim()).host; } catch { /* incomplete while typing */ }
  }
  const local = kind === "local";
  const blocked = useCheckBlocked(kind);
  const label = preset ? (lang === "en" ? preset.nameEn : preset.name) : name.trim() || t("这个服务", "this service");
  const trialSiteUrl = lang === "en" ? "https://meetgloss.com/?lang=en#trial" : "https://meetgloss.com/#trial";

  function choose(next: Preset | null) {
    setPreset(next);
    // The name it is saved under is in the interface's language.
    setName(next ? (lang === "en" ? next.nameEn : next.name) : "");
    setBaseUrl(next?.baseUrl ?? "");
    setKey("");
    setResult(null);
    setStep(1);
  }
  async function check() {
    setChecking(true);
    setResult(null);
    try {
      const found = await checkService({ preset: preset?.id, kind, name: name.trim(), baseUrl, key: key.trim() });
      setResult(found);
      if (found.ok) {
        setCaps({ ...found.caps, text: true });
        setDefaults(found.suggested);
      }
    } catch (e) {
      setResult({ ok: false, code: "other", message: errorText(e, t("检测失败", "Check failed")) });
    } finally {
      setChecking(false);
    }
  }
  async function save() {
    setSaving(true);
    try {
      const id = await createService({
        preset: preset?.id,
        kind,
        name: name.trim() || label,
        baseUrl,
        key: key.trim(),
        defaults: keptDefaults(defaults, caps),
        caps,
      });
      toast.success(t(`已添加「${label}」`, `Added ${label}`));
      onDone(id);
    } catch (e) {
      toast.error(errorText(e, t("保存失败", "Failed to save")));
    } finally {
      setSaving(false);
    }
  }
  const addressRow = (
    <Row
      stack
      label={t("接口地址", "Address")}
      hint={
        kind === "anthropic"
          ? t("留空用官方地址。", "Empty: the official address.")
          : local
            ? t("只接受本机或局域网地址。", "Only this computer or the local network.")
            : t("结尾带不带 /v1 以服务商文档为准，Gloss 不会自己补。", "With or without /v1, as the service documents it; Gloss adds nothing.")
      }
    >
      <Input
        data-field="baseUrl"
        aria-label={t("接口地址", "Address")}
        value={baseUrl}
        spellCheck={false}
        placeholder={kind === "anthropic" ? t("默认", "Default") : "https://api.example.com/v1"}
        onChange={(e) => {
          setBaseUrl(e.target.value.trim());
          setResult(null);
        }}
      />
    </Row>
  );

  if (invite !== null) return (
    <form className="grid gap-3" onSubmit={async (event) => {
      event.preventDefault();
      if (saving || !invite.trim()) return;
      setSaving(true);
      try {
        const id = await activateInvitation(invite.trim());
        toast.success(t("七天会议服务已启用", "Seven-day meeting access activated"));
        onDone(id);
      } catch (e) {
        toast.error(errorText(e, t("兑换失败", "Could not redeem invitation")));
      } finally {
        setSaving(false);
      }
    }}>
      <Row stack label={t("邀请码或邀请链接", "Invitation code or link")} hint={t("从首次兑换起可用七天。听写、翻译、读屏和回答将使用邀请方提供的服务。", "Valid for seven days from redemption. Speech, translation, screen reading and answers will use the issuer’s service.")}>
        <Input autoFocus type="password" autoComplete="off" aria-label={t("邀请码或邀请链接", "Invitation code or link")} value={invite} onChange={e => setInvite(e.target.value)} />
      </Row>
      {inviteHost && <p className="break-all text-[13px] text-muted">{t("邀请服务地址", "Invitation host")} · {inviteHost}</p>}
      <p className="text-[13px] text-muted">
        {t("还没有邀请码？", "No invitation yet? ")}
        <a href={trialSiteUrl} target="_blank" rel="noreferrer" className="font-medium text-brand underline-offset-4 hover:underline">
          {t("前往官网免费申请 7 天体验或查看详情", "Apply for a free 7-day trial or learn more on our website")}
        </a>
      </p>
      <div className="flex gap-2">
        <Button type="submit" disabled={saving || !invite.trim()}>{saving && <LoaderCircle className="animate-spin" />}{t("兑换并使用", "Redeem and use")}</Button>
        <Button type="button" variant="ghost" disabled={saving} onClick={() => setInvite(null)}>{t("返回", "Back")}</Button>
      </div>
    </form>
  );
  return (
    <div className="grid gap-4" data-add-service={step + 1}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StepDots step={step} />
        {onCancel && (
          <Button variant="ghost" size="sm" onClick={onCancel}>
            {t("取消", "Cancel")}
          </Button>
        )}
      </div>

      {step === 0 && (
        <>
          <p className="text-[15px] leading-relaxed text-muted">
            {t("选一个你有密钥的服务。只连一个也能用：Gloss 会把它能做的事都交给它。", "Choose a service you have a key for. One is enough: Gloss gives it every job it can do.")}
          </p>
          {isWebOnly && (
            <div data-web-services className="grid gap-1.5 rounded-xl bg-brand/[0.06] px-3.5 py-3 text-[13px] leading-[1.55]">
              <p className="text-fg/85">
                {t(
                  "在线版由浏览器直接连接 AI 服务。有邀请码就选「使用邀请码」；用自己的密钥，推荐 OpenRouter（一把密钥通吃各家模型），也支持 DeepSeek、Google Gemini、OpenAI、Anthropic 等允许浏览器直连的服务。",
                  "The online version connects to AI services straight from your browser. Have an invitation? Choose Use an invitation. With your own key, OpenRouter is recommended (one key for models from every maker); DeepSeek, Google Gemini, OpenAI, Anthropic and other services that allow direct browser access work too.",
                )}
              </p>
              <p className="text-muted">
                {t(
                  "个别服务不允许浏览器跨域连接（CORS），检测时会提示；这时换 OpenRouter，或改用桌面版。",
                  "A few services block direct browser access (CORS), and the check says so; then use OpenRouter, or the desktop app.",
                )}
              </p>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <button type="button" data-preset="invite" onClick={() => setInvite("")} className={cn("grid min-h-14 content-center rounded-xl border px-3 py-2 text-left hover:bg-surface-2", isWebOnly ? "border-brand/30 bg-brand/[0.04]" : "border-line")}>
              <span className="text-[15px] font-medium">{t("使用邀请码", "Use an invitation")}</span>
              <span className="text-[12px] text-faint">{t("七天会议服务", "Seven days of meeting access")}</span>
            </button>
            {PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                data-preset={p.id}
                onClick={() => choose(p)}
                className="grid min-h-14 content-center gap-0.5 rounded-xl bg-surface px-3 py-2 text-left shadow-[0_0_0_1px_var(--line)] transition-colors hover:bg-surface-2 dark:bg-white/[0.04]"
              >
                {/* Names wrap rather than lose their ends in two narrow columns. */}
                <span className="text-[15px] leading-snug font-medium text-fg">{lang === "en" ? p.nameEn : p.name}</span>
                <span className="text-[12px] leading-snug text-faint">
                  {added.some((a) => a.preset === p.id)
                    ? t("已添加", "Already added")
                    : p.kind === "local"
                      ? t("本机，不用密钥", "On this computer, no key")
                      : p.kind === "openrouter"
                        ? isWebOnly
                          ? t("推荐 · 一把密钥通吃", "Recommended · one key for all")
                          : t("一把密钥，很多模型", "One key, many models")
                        : t("官方接口", "Official API")}
                </span>
              </button>
            ))}
            <button
              type="button"
              data-preset="other"
              onClick={() => choose(null)}
              className="grid min-h-14 content-center gap-0.5 rounded-xl bg-surface px-3 py-2 text-left shadow-[0_0_0_1px_var(--line)] transition-colors hover:bg-surface-2 dark:bg-white/[0.04]"
            >
              <span className="text-[15px] leading-snug font-medium text-fg">{t("其他（OpenAI 兼容）", "Other (OpenAI-compatible)")}</span>
              <span className="text-[12px] leading-snug text-faint">{t("填地址和密钥", "Enter an address and a key")}</span>
            </button>
          </div>
        </>
      )}

      {step === 1 && (
        <>
          <Group title={t(`连接「${label}」`, `Connect ${label}`)}>
            {!preset && (
              <Row stack label={t("名称", "Name")}>
                <Input data-field="name" aria-label={t("名称", "Name")} value={name} placeholder={t("例如：公司中转", "e.g. Company relay")} onChange={(e) => setName(e.target.value)} />
              </Row>
            )}
            {(!preset || local) && addressRow}
            {!local && (
              <Row stack label={t("密钥", "API Key")} hint={keyKept(t)}>
                <Input
                  data-field="key"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={t("密钥", "API Key")}
                  placeholder={preset?.keyHint ?? "sk-…"}
                  value={key}
                  onChange={(e) => {
                    setKey(e.target.value);
                    setResult(null);
                  }}
                />
              </Row>
            )}
            <div className="flex flex-wrap items-center gap-3 px-3.5 py-2.5">
              <Button variant="secondary" size="sm" data-action="check" disabled={checking || blocked || (!preset && !baseUrl)} onClick={() => void check()}>
                {checking && <LoaderCircle className="animate-spin" />}
                {t("检测", "Check")}
              </Button>
              <span className="min-w-0 flex-1">
                {blocked ? (
                  <CheckBlocked />
                ) : result ? (
                  <CheckLine result={result} />
                ) : (
                  <span className="text-[13px] text-faint">{t("只读取模型列表，不产生费用。", "Only the model list is read; nothing is charged.")}</span>
                )}
              </span>
            </div>
          </Group>
          {preset && !local && <Advanced>{<Group>{addressRow}</Group>}</Advanced>}
          <div className="flex justify-between gap-2">
            <Button variant="ghost" size="sm" onClick={() => setStep(0)}>
              <ArrowLeft />
              {t("上一步", "Back")}
            </Button>
            <Button variant="brand" size="sm" data-action="next" disabled={!result?.ok} onClick={() => setStep(2)}>
              {t("下一步", "Next")}
            </Button>
          </div>
        </>
      )}

      {step === 2 && (
        <>
          <Group
            title={t(`「${label}」的默认模型`, `Default models of ${label}`)}
            footer={t("之后可以在「用途」里给每件事单独换模型。", "Later you can choose another model for each job under Jobs.")}
          >
            <ModelSlots caps={caps} defaults={defaults} lists={result?.ok ? result.lists : undefined} onCaps={setCaps} onDefaults={setDefaults} />
          </Group>
          <div className="flex justify-between gap-2">
            <Button variant="ghost" size="sm" onClick={() => setStep(1)}>
              <ArrowLeft />
              {t("上一步", "Back")}
            </Button>
            <Button variant="brand" size="sm" data-action="save-service" disabled={saving || !defaults.chat} onClick={() => void save()}>
              {saving && <LoaderCircle className="animate-spin" />}
              {t("保存", "Save")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** Changing a service that is already there: name, key, address, models. */
function EditService({ provider, onDone }: { provider: Provider; onDone: () => void }) {
  const { tr: t } = useTr();
  const [name, setName] = useState(provider.name);
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl);
  const [key, setKey] = useState("");
  const [caps, setCaps] = useState<ProviderCaps>({ ...provider.caps, text: true });
  const [defaults, setDefaults] = useState<ProviderDefaults>(provider.defaults);
  const [result, setResult] = useState<CheckResult | null>(null);
  const [busy, setBusy] = useState<"" | "check" | "save">("");
  const blocked = useCheckBlocked(provider.kind);
  // The model lists to suggest from, without a click (never a cloud service in privacy mode).
  useEffect(() => {
    if (provider.usable && !blocked) void checkService({ id: provider.id }).then((found) => found.ok && setResult(found)).catch(() => {});
  }, [provider.id, blocked]);
  async function check() {
    setBusy("check");
    try {
      setResult(await checkService({ id: provider.id, baseUrl, key: key.trim() || undefined }));
    } catch (e) {
      setResult({ ok: false, code: "other", message: errorText(e, t("检测失败", "Check failed")) });
    } finally {
      setBusy("");
    }
  }
  async function save(patch?: { key: string }) {
    setBusy("save");
    try {
      await updateService(provider.id, patch ?? { name, baseUrl, defaults: keptDefaults(defaults, caps), caps, ...(key.trim() ? { key: key.trim() } : {}) });
      toast.success(patch ? t("密钥已移除", "Key removed") : t("已保存", "Saved"));
      onDone();
    } catch (e) {
      toast.error(errorText(e, t("保存失败", "Failed to save")));
    } finally {
      setBusy("");
    }
  }
  return (
    <div className="grid gap-4" data-edit-service={provider.id}>
      <button type="button" onClick={onDone} className="flex h-8 w-fit items-center gap-1 rounded-md pr-2 text-[13px] font-medium text-muted hover:text-fg">
        <ArrowLeft className="size-3.5" />
        {t("返回服务列表", "Back to services")}
      </button>
      <Group title={provider.name}>
        <Row stack label={t("名称", "Name")}>
          <Input aria-label={t("名称", "Name")} value={name} onChange={(e) => setName(e.target.value)} />
        </Row>
        {provider.kind !== "local" && (
          <Row
            stack
            label={t("密钥", "API Key")}
            hint={
              provider.key
                ? t(`已保存 ${provider.key}${provider.keySource === "env" ? "（来自 .env）" : ""}。要更换就填新的。`, `Saved: ${provider.key}${provider.keySource === "env" ? " (from .env)" : ""}. Enter a new one to replace it.`)
                : t("还没有密钥。", "No key yet.")
            }
          >
            <div className="flex gap-2">
              <Input data-field="key" type="password" autoComplete="off" spellCheck={false} aria-label={t("新的密钥", "New key")} value={key} onChange={(e) => setKey(e.target.value)} />
              {provider.keySource === "app" && (
                <Button variant="ghost" size="sm" className="h-9 shrink-0 text-danger hover:bg-danger/10 hover:text-danger" disabled={!!busy} onClick={() => void save({ key: "" })}>
                  {t("移除密钥", "Remove key")}
                </Button>
              )}
            </div>
          </Row>
        )}
        <Row stack label={t("接口地址", "Address")}>
          <Input data-field="baseUrl" aria-label={t("接口地址", "Address")} value={baseUrl} spellCheck={false} placeholder={provider.kind === "anthropic" ? t("默认", "Default") : ""} onChange={(e) => setBaseUrl(e.target.value.trim())} />
        </Row>
        <div className="flex flex-wrap items-center gap-3 px-3.5 py-2.5">
          <Button variant="secondary" size="sm" disabled={!!busy || blocked} onClick={() => void check()}>
            {busy === "check" && <LoaderCircle className="animate-spin" />}
            {t("检测", "Check")}
          </Button>
          <span className="min-w-0 flex-1">{blocked ? <CheckBlocked /> : <CheckLine result={result} />}</span>
        </div>
      </Group>
      <Group title={t("默认模型", "Default models")}>
        <ModelSlots caps={caps} defaults={defaults} lists={result?.ok ? result.lists : undefined} onCaps={setCaps} onDefaults={setDefaults} />
      </Group>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onDone}>
          {t("取消", "Cancel")}
        </Button>
        <Button variant="brand" size="sm" data-action="save-service" disabled={!!busy || !name.trim() || !defaults.chat} onClick={() => void save()}>
          {busy === "save" && <LoaderCircle className="animate-spin" />}
          {t("保存", "Save")}
        </Button>
      </div>
    </div>
  );
}

/** One connected service: name, state, what it can do, check, edit, delete. */
function ServiceRow({
  provider,
  state,
  onEdit,
  onChanged,
}: {
  provider: Provider;
  state?: ModelCatalog["services"][number];
  onEdit: () => void;
  onChanged: () => void;
}) {
  const { lang, tr: t } = useTr();
  const [result, setResult] = useState<CheckResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const blocked = useCheckBlocked(provider.kind);
  async function check() {
    setChecking(true);
    try {
      setResult(await checkService({ id: provider.id }));
      onChanged();
    } catch (e) {
      setResult({ ok: false, code: "other", message: errorText(e, t("检测失败", "Check failed")) });
    } finally {
      setChecking(false);
    }
  }
  const status = blocked
    ? { ok: false, text: t("隐私模式开启，不使用也不检测", "Privacy mode is on: not used or checked") }
    : result
    ? { ok: result.ok, text: checkSummary(result, t, lang) }
    : !provider.usable
      ? { ok: false, text: provider.kind === "local" ? t("地址不是本机或局域网", "Not a local address") : t("缺少密钥", "No key yet") }
      : state?.error
        ? { ok: false, text: state.error }
        : { ok: true, text: state?.count ? t(`已连接 · ${state.count} 个模型`, `Connected · ${enCount(state.count, "model")}`) : t("已连接", "Connected") };
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3.5 py-2.5" data-service={provider.id} data-service-ok={String(status.ok)}>
      <div className="grid min-w-0 flex-1 gap-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="truncate text-[15px] font-medium text-fg">{provider.name}</span>
          <CapTags provider={provider} />
          {/* Which key it is, by its last four characters (all that leaves the server). */}
          {provider.key && (
            <span data-key-hint className="font-mono text-[12px] text-faint" title={provider.keySource === "env" ? t("来自 .env", "From .env") : undefined}>
              {t("密钥", "Key")} {provider.key}
            </span>
          )}
        </span>
        <span className={cn("flex items-start gap-1.5 text-[13px] leading-[1.45]", status.ok ? "text-live" : "text-warn")}>
          <span className={cn("mt-[7px] size-1.5 shrink-0 rounded-full", status.ok ? "bg-live" : "bg-warn")} />
          <span className="min-w-0 break-words">{provider.inviteExpiresAt && !provider.usable ? t("邀请已到期", "Invitation expired") : status.text}</span>
        </span>
        {provider.inviteExpiresAt && !provider.usable && (
          <a
            href={lang === "en" ? "https://meetgloss.com/?lang=en#trial" : "https://meetgloss.com/#trial"}
            target="_blank"
            rel="noreferrer"
            className="text-[13px] font-medium text-brand underline-offset-4 hover:underline"
          >
            {t("前往官网续申或了解详情", "Visit website for details")}
          </a>
        )}
        {provider.inviteExpiresAt && <time dateTime={provider.inviteExpiresAt} className="text-[13px] text-muted">{t("有效期至 ", "Expires ")}{new Date(provider.inviteExpiresAt).toLocaleString(lang)}</time>}
      </div>
      <Button
        variant="secondary"
        size="sm"
        disabled={checking || blocked}
        title={blocked ? t("隐私模式开启时不检测云端服务", "Cloud services are not checked in privacy mode") : undefined}
        aria-label={t(`检测 ${provider.name}`, `Check ${provider.name}`)}
        onClick={() => void check()}
      >
        {checking && <LoaderCircle className="animate-spin" />}
        {t("检测", "Check")}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={t(`「${provider.name}」的更多操作`, `More for ${provider.name}`)}>
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {!provider.inviteExpiresAt && <DropdownMenuItem onSelect={onEdit}>
            <Pencil />
            {t("编辑", "Edit")}
          </DropdownMenuItem>}
          <DropdownMenuItem onSelect={() => setConfirm(true)}>
            <Trash2 />
            {t("删除", "Delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t(`删除「${provider.name}」？`, `Delete ${provider.name}?`)}
        description={
          isWebOnly
            ? t("它的密钥会从这个浏览器里移除；交给它的用途会改回自动选择。", "Its key is removed from this browser; jobs that used it go back to automatic.")
            : t("它的密钥会从这台电脑上移除；交给它的用途会改回自动选择。", "Its key is removed from this computer; jobs that used it go back to automatic.")
        }
        confirm={t("删除", "Delete")}
        onConfirm={() =>
          void deleteService(provider.id)
            .then(() => {
              toast.success(t("已删除", "Deleted"));
              onChanged();
            })
            .catch((e) => toast.error(errorText(e, t("删除失败", "Could not delete"))))
        }
      />
    </div>
  );
}

/**
 * Settings → AI services, upper half: the connected services, and adding or
 * editing one in place. Changes here are saved at once.
 */
export function Services({
  catalog,
  onChanged,
  adding,
  setAdding,
  onView,
}: {
  catalog: ModelCatalog;
  /** A service was added, changed or removed: reload what depends on it. */
  onChanged: () => void;
  adding: boolean;
  setAdding: (adding: boolean) => void;
  /** Tells the page whether the list or one service's form is showing. */
  onView?: (view: "list" | "edit") => void;
}) {
  const { tr: t } = useTr();
  const providers = useGlossStore((s) => s.config?.providers ?? []);
  const [editing, setEditing] = useState<string | null>(null);
  const edited = providers.find((p) => p.id === editing);
  useEffect(() => onView?.(edited ? "edit" : "list"), [!!edited]);
  if (adding)
    return (
      <AddService
        onCancel={() => setAdding(false)}
        onDone={() => {
          setAdding(false);
          onChanged();
        }}
      />
    );
  if (edited)
    return (
      <EditService
        provider={edited}
        onDone={() => {
          setEditing(null);
          onChanged();
        }}
      />
    );
  return (
    <Group title={t("已连接的服务", "Connected services")} footer={isWebOnly
      ? t("密钥只保存在这个浏览器里，界面只显示最后 4 位。用途选「自动」时，按这里的顺序取第一个能做的服务。", "Keys stay in this browser; only the last 4 characters are shown. A job set to Automatic takes the first service here that can do it.")
      : t("密钥只保存在这台电脑上，界面只显示最后 4 位。用途选「自动」时，按这里的顺序取第一个能做的服务。", "Keys stay on this computer; only the last 4 characters are shown. A job set to Automatic takes the first service here that can do it.")}>
      {providers.map((provider) => (
        <ServiceRow key={provider.id} provider={provider} state={catalog.services.find((s) => s.id === provider.id)} onEdit={() => setEditing(provider.id)} onChanged={onChanged} />
      ))}
      {!providers.length && (
        <Callout tone="info" className="rounded-none">
          <span>{t("还没有连接任何服务。添加一个，填上密钥就能用。", "No service is connected yet. Add one and enter its key to get going.")}</span>
        </Callout>
      )}
      <div className="px-3.5 py-2.5">
        <Button variant="secondary" size="sm" data-action="add-service" onClick={() => setAdding(true)}>
          <Plus />
          {t("添加服务", "Add a service")}
        </Button>
      </div>
    </Group>
  );
}
