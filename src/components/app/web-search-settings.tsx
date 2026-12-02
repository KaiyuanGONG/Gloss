import { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Callout, Group, Row, selectClass } from "@/components/ui/form-list";
import { Input } from "@/components/ui/input";
import { useTr } from "@/lib/i18n";
import { checkSearch, saveSearch } from "@/lib/search-client";
import { useGlossStore } from "@/lib/store";
import { cn } from "@/lib/utils";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Settings → AI services → Web search: the service a question searches when
 * the user turns on "Web" for it. Saved at once, like the services above.
 */
export function WebSearchSettings({ privacy }: { privacy: boolean }) {
  const { tr: t } = useTr();
  const current = useGlossStore((s) => s.config?.search ?? null);
  // The invitation's search needs no setup; the form is for a service of one's own.
  const trial = current?.kind === "trial";
  const search = trial ? null : current;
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
          hint={t("Tavily、Brave 要在它们的网站上申请 Key；博查面向国内；SearXNG 是自己部署的开源搜索。", "Tavily and Brave give you a key on their sites; Bocha serves mainland China; SearXNG is open-source search you host yourself.")}
        >
          <select aria-label={t("搜索服务", "Search service")} className={cn(selectClass, "w-44")} value={kind} onChange={(e) => { setKind(e.target.value as typeof kind); setResult(null); }}>
            <option value="">{t("不使用", "None")}</option>
            <option value="tavily">Tavily</option>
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
            hint={keySaved ? t(`已保存 ${search?.key}，留空保持不变。只保存在这台电脑上。`, `Saved ${search?.key}; leave it empty to keep it. Kept on this computer only.`) : t("只保存在这台电脑上。", "Kept on this computer only.")}
          >
            <Input aria-label={t("搜索服务的 Key", "Search service key")} type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />
          </Row>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2 px-3.5 py-2.5">
          {search?.usable && kind === saved && !changed && (
            <Button variant="secondary" size="sm" disabled={!!busy || privacy} onClick={() => void check()}>
              {busy === "check" && <LoaderCircle className="animate-spin" />}
              {t("检测", "Check")}
            </Button>
          )}
          <Button variant="secondary" size="sm" disabled={!!busy || !changed} onClick={() => void save()}>
            {busy === "save" && <LoaderCircle className="animate-spin" />}
            {kind ? t("保存", "Save") : t("关闭联网查询", "Turn web search off")}
          </Button>
        </div>
        {trial && !result && (
          <div className="px-3.5 pb-3">
            <Callout tone="info">
              {t("邀请试用已包含联网查询，按试用次数计。在这里设置自己的搜索服务后，改用你自己的。", "Your invitation includes web search, counted against the trial. Set up a service of your own here to use it instead.")}
            </Callout>
          </div>
        )}
        {(result || privacy) && (
          <div className="px-3.5 pb-3">
            {result ? (
              <Callout tone={result.ok ? "ok" : "danger"}>{result.text}</Callout>
            ) : (
              <Callout tone="info">{t("现在是隐私模式：提问时不会联网。", "Privacy mode is on: questions never search the web.")}</Callout>
            )}
          </div>
        )}
      </div>
    </Group>
  );
}
