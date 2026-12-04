import { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Callout, Group, Row, selectClass } from "@/components/ui/form-list";
import { Input } from "@/components/ui/input";
import type { SearchService } from "@/lib/ai";
import { useTr } from "@/lib/i18n";
import { checkSearch, saveSearch } from "@/lib/search-client";
import { useGlossStore } from "@/lib/store";
import { cn } from "@/lib/utils";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function WebSearchSettings({ privacy, inviteService }: { privacy: boolean; inviteService: string | null }) {
  const { tr: t } = useTr();
  const config = useGlossStore((s) => s.config);
  const title = t("联网查询", "Web search");
  if (privacy) {
    return <Group title={title}><div data-web-search><Row label={t("隐私模式下已关闭", "Off in privacy mode")} /></div></Group>;
  }
  if (config?.privacy || (config?.inviteService ?? null) !== inviteService) {
    const hint = inviteService
      ? t("保存后会使用这个邀请码的搜索服务。", "Save to use the search service included with this invitation.")
      : t("保存后可以查看和设置自己的搜索服务。", "Save to view and configure your own search service.");
    return <Group title={title}><div data-web-search><Row label={hint} /></div></Group>;
  }
  const search = config?.search;
  if (inviteService) {
    const trial = search?.kind === "trial" ? search : null;
    const hint = trial?.usable
      ? t("手动提问时默认开启。可以在发送前点「联网」，仅对这一题关闭。", "On by default for manual questions. Turn off Web before sending to skip it for that question.")
      : trial?.status === "expired" ? t("邀请码已过期。", "This invitation has expired.")
      : trial?.status === "exhausted" ? t("本邀请的联网查询额度已用完。", "This invitation has no web searches left.")
      : t("此邀请暂时无法联网查询。", "Web search is currently unavailable for this invitation.");
    return (
      <Group title={title} footer={trial?.usable ? t("每次搜索使用邀请方的额度。搜索词经邀请网关发给搜索服务，来源列在回答下方。", "Searches use the invitation’s allowance. The invitation gateway sends the query to the search service. Sources appear below the answer.") : undefined}>
        <div data-web-search>
          <Row label={t("邀请提供的搜索服务", "Search included with your invitation")} hint={hint}>
            <span className="text-[13px] text-muted">{trial?.provider ? trial.name : t("由邀请方管理", "Managed by the host")}</span>
          </Row>
        </div>
      </Group>
    );
  }
  return <PersonalSearchSettings search={search?.kind === "trial" ? null : search ?? null} />;
}

function PersonalSearchSettings({ search }: { search: SearchService | null }) {
  const { tr: t } = useTr();
  const [kind, setKind] = useState(search?.kind ?? "");
  const [key, setKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(search?.baseUrl ?? "");
  const [busy, setBusy] = useState<"" | "save" | "check">("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    setKind(search?.kind ?? "");
    setBaseUrl(search?.baseUrl ?? "");
  }, [search?.kind, search?.baseUrl]);
  const saved = search?.kind ?? "";
  const changed = kind !== saved || !!key.trim() || (kind === "searxng" && baseUrl.trim() !== (search?.baseUrl ?? ""));
  const keySaved = !!search?.key && search.kind === kind;

  async function save() {
    setBusy("save");
    setResult(null);
    try {
      await saveSearch({ kind, key: key.trim(), baseUrl: baseUrl.trim() });
      setKey("");
      setResult({ ok: true, text: kind ? t("已保存。可以点「检测」试一次搜索。", "Saved. Use Check to try one search.") : t("已关闭联网查询。", "Web search is off.") });
    } catch (error) {
      setResult({ ok: false, text: errorText(error) });
    } finally {
      setBusy("");
    }
  }
  async function check() {
    setBusy("check");
    setResult(null);
    try {
      const r = await checkSearch();
      setResult({ ok: true, text: t(`能用：${r.service} 找到 ${r.count} 条，用了 ${(r.ms / 1000).toFixed(1)} 秒。`, `Works: ${r.service} found ${r.count} in ${(r.ms / 1000).toFixed(1)} s.`) });
    } catch (error) {
      setResult({ ok: false, text: errorText(error) });
    } finally {
      setBusy("");
    }
  }

  return (
    <Group
      title={t("联网查询（可选）", "Web search (optional)")}
      footer={t(
        "提问时打开「联网」才会搜索：只把一句搜索词发给搜索服务，搜到的结果和问题一起交给回答模型，来源列在回答下面。「检测」会用掉一次搜索额度。隐私模式下不联网。",
        "A question searches only when you turn on Web for it: a short query goes to the search service, the results go to the answer model with the question, and the sources are listed under the answer. Check uses one search of your allowance. Privacy mode never searches.",
      )}
    >
      <div data-web-search>
        <Row
          label={t("搜索服务", "Search service")}
          hint={t("云搜索使用所选服务的 Key。SearXNG 可以自建。", "Use a key from the selected cloud search service. You can host SearXNG yourself.")}
        >
          <select aria-label={t("搜索服务", "Search service")} className={cn(selectClass, "w-44")} value={kind} onChange={(e) => { setKind(e.target.value as typeof kind); setResult(null); }}>
            <option value="">{t("不使用", "None")}</option>
            <option value="tavily">Tavily</option>
            <option value="deepseek">DeepSeek</option>
            <option value="brave">Brave Search</option>
            <option value="bocha">{t("博查（国内）", "Bocha (China)")}</option>
            <option value="searxng">{t("SearXNG（自建）", "SearXNG (self-hosted)")}</option>
          </select>
        </Row>
        {kind === "searxng" && (
          <Row stack label={t("地址", "Address")} hint={t("实例要在 settings.yml 里允许 JSON 格式。", "The instance must allow the JSON format in settings.yml.")}>
            <Input aria-label={t("SearXNG 地址", "SearXNG address")} value={baseUrl} placeholder="http://127.0.0.1:8080" spellCheck={false} onChange={(e) => setBaseUrl(e.target.value)} />
          </Row>
        )}
        {kind && (
          <Row
            stack
            label={kind === "searxng" ? t("Key（可选）", "Key (optional)") : "Key"}
            hint={keySaved ? t(`当前 Key ${search?.key}，留空继续使用。`, `Current key ${search?.key}. Leave blank to keep using it.`) : kind === "searxng"
              ? t("Key 只保存在本机。", "The key stays on this computer.")
              : t("可以在这里填 Key，或在本机 .env 设置 GLOSS_SEARCH_API_KEY 后留空。", "Enter a key here, or leave this blank if GLOSS_SEARCH_API_KEY is set in your local .env.")}
          >
            <Input aria-label={t("搜索服务的 Key", "Search service key")} type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />
          </Row>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2 px-3.5 py-2.5">
          {search?.usable && kind === saved && !changed && (
            <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => void check()}>
              {busy === "check" && <LoaderCircle className="animate-spin" />}
              {t("检测", "Check")}
            </Button>
          )}
          <Button variant="secondary" size="sm" disabled={!!busy || !changed} onClick={() => void save()}>
            {busy === "save" && <LoaderCircle className="animate-spin" />}
            {kind ? t("保存", "Save") : t("关闭联网查询", "Turn web search off")}
          </Button>
        </div>
        {result && (
          <div className="px-3.5 pb-3">
            <Callout tone={result.ok ? "ok" : "danger"}>{result.text}</Callout>
          </div>
        )}
      </div>
    </Group>
  );
}
