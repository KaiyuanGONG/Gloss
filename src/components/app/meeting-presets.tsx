import { useId, useRef, useState } from "react";
import { Check, Ellipsis, LoaderCircle, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { api, type AiConfig, type AiConfigPatch, type MeetingPreset, type MeetingPresetOptions } from "@/lib/ai";
import { saveConfig } from "@/lib/config-client";
import { useTr } from "@/lib/i18n";
import { presetConfigOptions, presetSessionOptions } from "@/lib/meeting-preset-client";
import { PRESET_NAME_MAX } from "@/lib/meeting-presets.mjs";
import { screenCaptureSupported } from "@/lib/platform";
import { useGlossStore, type GlossaryEntry } from "@/lib/store";
import { cn, uid } from "@/lib/utils";

type PresetAction = NonNullable<AiConfigPatch["presetAction"]>;
type Edit = { type: "create" } | { type: "rename" | "delete"; preset: MeetingPreset };

function PresetMenu({ preset, disabled, onEdit }: {
  preset: MeetingPreset;
  disabled?: boolean;
  onEdit: (edit: Edit) => void;
}) {
  const { tr: t } = useTr();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          disabled={disabled}
          aria-label={t(`管理「${preset.name}」`, `Manage ${preset.name}`)}
          className="shrink-0 rounded-full max-sm:size-11"
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => onEdit({ type: "rename", preset })}>
          <Pencil /> {t("重命名", "Rename")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onEdit({ type: "delete", preset })}>
          <Trash2 /> {t("删除", "Delete")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PresetEditor({ edit, onClose, onSubmit }: {
  edit: Edit;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
}) {
  const { tr: t } = useTr();
  const [name, setName] = useState(edit.type === "create" ? "" : edit.preset.name);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const id = useId();
  const trigger = useRef(document.activeElement);
  const deleting = edit.type === "delete";

  async function submit() {
    if (!name.trim() || pending) return;
    setPending(true);
    setError(false);
    try {
      await onSubmit(name.trim());
      onClose();
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
      <DialogContent
        hideClose
        aria-describedby={deleting ? id : undefined}
        onCloseAutoFocus={(event) => {
          if (trigger.current instanceof HTMLElement && trigger.current.isConnected) {
            event.preventDefault();
            trigger.current.focus({ preventScroll: true });
          }
        }}
      >
        <DialogTitle>
          {edit.type === "create"
            ? t("保存为常用方案", "Save setup as a preset")
            : deleting
              ? t("删除常用方案", "Delete preset")
              : t("重命名常用方案", "Rename preset")}
        </DialogTitle>
        <form className="grid gap-4" aria-busy={pending} onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          {deleting ? (
            <DialogDescription id={id}>{t(`删除「${edit.preset.name}」？`, `Delete “${edit.preset.name}”?`)}</DialogDescription>
          ) : (
            <label className="grid gap-1.5 text-[14px] font-medium">
              {t("方案名称", "Preset name")}
              <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={PRESET_NAME_MAX} disabled={pending} />
            </label>
          )}
          {error && <p role="alert" className="text-[13px] text-danger">{t("未能保存方案改动，请重试。", "Couldn’t save the preset change. Try again.")}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>{t("取消", "Cancel")}</Button>
            <Button type="submit" variant={deleting ? "danger" : "brand"} disabled={!name.trim() || pending}>
              {pending && <LoaderCircle aria-hidden className="animate-spin" />}
              {deleting ? t("删除", "Delete") : t("保存", "Save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function editAction(edit: Exclude<Edit, { type: "create" }>, name: string): PresetAction {
  const id = edit.preset.id;
  return edit.type === "rename" ? { type: "rename", id, name } : { type: "delete", id };
}

export function MeetingPresetBar({ config, current, busy, onApply, onUpdate }: {
  config: AiConfig;
  current: MeetingPresetOptions;
  busy: boolean;
  onApply: (id: string) => void;
  onUpdate: (preset: MeetingPreset) => void;
}) {
  const { tr: t } = useTr();
  const [edit, setEdit] = useState<Edit | null>(null);
  const title = useId();
  const presets = config.presets ?? [];
  const active = presets.find((preset) => preset.id === config.activePresetId);
  const applied = active && presetSessionOptions(active, screenCaptureSupported);
  const expected = active && { ...active, source: applied?.source, screenOn: applied?.screenOn };
  const dirty = expected && (Object.keys(current) as (keyof MeetingPresetOptions)[]).some((key) => current[key] !== expected[key]);

  return (
    <section aria-labelledby={title} className="grid gap-2">
      <h2 id={title} className="px-1 text-[15px] font-semibold">{t("我的常用方案", "My presets")}</h2>
      <div className="flex flex-wrap items-center gap-2">
        {presets.map((preset) => {
          const selected = preset.id === active?.id;
          return (
            <div
              key={preset.id}
              className={cn(
                "flex max-w-full items-center rounded-full shadow-hairline",
                selected ? "bg-brand/[0.08] shadow-[0_0_0_1px_var(--brand)]" : "bg-surface",
              )}
            >
              <button
                type="button"
                aria-pressed={selected}
                title={preset.name}
                disabled={busy}
                onClick={() => onApply(preset.id)}
                className="flex min-h-8 min-w-0 items-center gap-1.5 rounded-full pl-3 text-[13px] font-medium outline-none hover:text-brand focus-visible:shadow-focus disabled:opacity-50 max-sm:min-h-10"
              >
                {selected && <Check className="size-3.5 shrink-0 text-brand" aria-hidden />}
                <span className="truncate">{preset.name}</span>
              </button>
              <PresetMenu preset={preset} disabled={busy} onEdit={setEdit} />
            </div>
          );
        })}
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="rounded-full max-sm:min-h-10"
          disabled={busy}
          onClick={() => setEdit({ type: "create" })}
        >
          <Plus /> {dirty ? t("另存为…", "Save as…") : t("保存当前配置", "Save current setup")}
        </Button>
        {dirty && active && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="rounded-full text-brand max-sm:min-h-10"
            disabled={busy}
            onClick={() => {
              // Keep saved desktop-only settings if this device substituted a fallback.
              const source = current.source === applied?.source ? active.source : current.source;
              const screenOn = current.screenOn === applied?.screenOn ? active.screenOn : current.screenOn;
              onUpdate({ id: active.id, name: active.name, ...current, source, screenOn });
            }}
          >
            <Check /> {t("更新此方案", "Update preset")}
          </Button>
        )}
      </div>
      {edit && (
        <PresetEditor
          edit={edit}
          onClose={() => setEdit(null)}
          onSubmit={async (name) => {
            await saveConfig((latest) => ({
              presetAction: edit.type === "create"
                ? { type: "save", preset: { id: uid("preset"), name, ...current, ...presetConfigOptions(latest) } }
                : editAction(edit, name),
            }));
            if (edit.type === "create") toast.success(t("常用方案已保存", "Preset saved"));
            if (edit.type === "delete") {
              useGlossStore.getState().setGlossary(await api<{ entries: GlossaryEntry[]; version: number }>("/api/glossary"));
            }
          }}
        />
      )}
    </section>
  );
}

export function PresetManagement() {
  const { tr: t } = useTr();
  const config = useGlossStore((s) => s.config);
  const [edit, setEdit] = useState<Edit | null>(null);
  if (!config) return null;
  const presets = config.presets ?? [];
  return (
    <>
      {presets.length === 0 ? (
        <p className="text-[14px] text-muted">{t("在新会议页保存一套配置，就会出现在这里。", "Save a setup on the New meeting page and it will appear here.")}</p>
      ) : (
        <ul className="divide-y divide-line rounded-xl bg-surface shadow-hairline">
          {presets.map((preset) => (
            <li key={preset.id} className="flex min-w-0 items-center justify-between gap-2 py-1 pr-1 pl-3.5">
              <span className="min-w-0 truncate text-[15px]" title={preset.name}>{preset.name}</span>
              <PresetMenu preset={preset} onEdit={setEdit} />
            </li>
          ))}
        </ul>
      )}
      {edit && edit.type !== "create" && (
        <PresetEditor
          edit={edit}
          onClose={() => setEdit(null)}
          onSubmit={async (name) => {
            await saveConfig({ presetAction: editAction(edit, name) });
            if (edit.type === "delete") {
              useGlossStore.getState().setGlossary(await api<{ entries: GlossaryEntry[]; version: number }>("/api/glossary"));
            }
          }}
        />
      )}
    </>
  );
}
