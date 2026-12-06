import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

const site = new URL("../site/", import.meta.url);
const canonicalOrigin = "https://meetgloss.com";
const pages = new Map([["/", "index.html"], ["/privacy", "privacy.html"]]);
const publicUrls = [...pages.keys()].map((path) => canonicalOrigin + path);
const sitemapUrl = canonicalOrigin + "/sitemap.xml";
const homeTitle = "MeetGloss — Your AI Meeting Companion";
const homeDescription = "MeetGloss is an AI-powered meeting companion designed to help you stay focused, understand conversations, and capture what matters.";
const readSite = (file) => readFile(new URL(file, site), "utf8");

const crawlerAgents = {
  Googlebot: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  bingbot: "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
  "OAI-SearchBot": "Mozilla/5.0 (compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)",
  "ChatGPT-User": "Mozilla/5.0 (compatible; ChatGPT-User/1.0; +https://openai.com/bot)",
  PerplexityBot: "Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)",
  "Perplexity-User": "Mozilla/5.0 (compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)",
};

function attributes(tag) {
  return Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
    .map(([, name, double, single]) => [name.toLowerCase(), double ?? single]));
}

function tags(html, tag) {
  return [...html.matchAll(new RegExp(`<${tag}(?=[\\s/>])[^>]*>`, "gi"))]
    .map(([match]) => attributes(match));
}

function hasNoindex(value = "") {
  return /(?:^|[\s,:])(?:noindex|none)(?:$|[\s,])/i.test(value);
}

function assertIndexableHtml(html, path) {
  const [head] = html.match(/<head\b[^>]*>[\s\S]*?<\/head>/i) ?? [];
  assert.ok(head, `${path} must have an HTML head`);
  const titles = [...head.matchAll(/<title\b[^>]*>([^<]*)<\/title>/gi)].map(([, title]) => title.trim());
  assert.equal(titles.length, 1, `${path} must have one title`);
  assert.match(titles[0], /\bMeetGloss\b/);
  const [{ lang } = {}] = tags(html, "html");
  assert.match(lang ?? "", /^(?:zh-CN|en)$/);
  assert.equal(tags(html, "main").length, 1, `${path} must have one main landmark`);
  const headings = [...html.matchAll(/<h1(?:\s[^>]*)?>([\s\S]*?)<\/h1>/gi)];
  assert.equal(headings.length, 1, `${path} must have one H1 in initial HTML`);
  assert.ok(headings[0][1].replace(/<[^>]*>/g, "").trim(), `${path} must have H1 text`);

  const metadata = tags(head, "meta");
  const values = (field) => metadata.filter((meta) => (meta.name ?? meta.property) === field)
    .map((meta) => meta.content?.trim() ?? "");
  for (const field of ["description", "og:type", "og:title", "og:description", "og:image", "twitter:card"]) {
    const matches = values(field);
    assert.ok(matches.length === 1 && matches[0], `${path} must have one nonempty ${field}`);
  }
  assert.deepEqual(values("og:site_name"), ["MeetGloss"]);
  assert.deepEqual(values("og:url"), [canonicalOrigin + path]);
  if (path === "/") {
    assert.deepEqual(titles, [homeTitle]);
    assert.deepEqual(values("description"), [homeDescription]);
    assert.deepEqual(values("og:title"), [homeTitle]);
    assert.deepEqual(values("og:description"), [homeDescription]);
  }
  assert.ok(!metadata.some(({ name, content }) => /^(?:robots|googlebot|bingbot|oai-searchbot|perplexitybot)$/i.test(name ?? "")
    && hasNoindex(content)), `${path} must allow indexing`);

  const links = tags(head, "link");
  assert.deepEqual(links.filter(({ rel }) => rel === "canonical").map(({ href }) => href), [canonicalOrigin + path]);
  for (const rel of ["icon", "apple-touch-icon"]) {
    assert.ok(links.some((link) => link.rel === rel && link.href), `${path} must link a ${rel}`);
  }
  return { title: titles[0], image: values("og:image")[0], links };
}

function assertHomeEntities(html) {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  const data = scripts.filter(([, attrs]) => attributes(attrs).type === "application/ld+json")
    .flatMap(([, , json]) => {
      const parsed = JSON.parse(json);
      return parsed["@graph"] ?? (Array.isArray(parsed) ? parsed : [parsed]);
    });
  for (const [type, name] of [["WebSite", "MeetGloss"], ["SoftwareApplication", "Gloss"]]) {
    const entities = data.filter((entry) => [entry["@type"]].flat().includes(type));
    assert.equal(entities.length, 1, `Homepage must describe one ${type}`);
    assert.equal(entities[0].name, name);
    assert.equal(entities[0].url, canonicalOrigin + "/");
  }
  assert.doesNotMatch(JSON.stringify(data), /"(?:offers|price|aggregateRating|review)"\s*:/);
}

function assertSitemap(xml) {
  assert.match(xml, /<urlset\s+xmlns=["']http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9["']/);
  assert.match(xml, /<\/urlset>\s*$/);
  const entries = [...xml.matchAll(/<url\b[^>]*>([\s\S]*?)<\/url>/gi)];
  assert.equal(entries.length, publicUrls.length);
  const urls = entries.map(([, entry]) => {
    const locations = [...entry.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)];
    assert.equal(locations.length, 1);
    return locations[0][1];
  });
  assert.deepEqual(urls.sort(), [...publicUrls].sort());
}

function assertRobots(robots) {
  const groups = [];
  const sitemaps = [];
  let group;
  for (const line of robots.split(/\r?\n/)) {
    const match = line.split("#", 1)[0].match(/^\s*([\w-]+):\s*(.*?)\s*$/);
    if (!match) continue;
    const [, field, value] = match;
    switch (field.toLowerCase()) {
      case "user-agent":
        if (!group || group.rules.length) {
          group = { agents: [], rules: [] };
          groups.push(group);
        }
        group.agents.push(value.toLowerCase());
        break;
      case "allow":
      case "disallow":
        if (group && value) group.rules.push({ allow: field.toLowerCase() === "allow", pattern: value });
        break;
      case "sitemap":
        sitemaps.push(value);
        break;
    }
  }
  assert.ok(groups.some(({ agents }) => agents.includes("*")), "Missing default crawler group");
  assert.ok(sitemaps.includes(sitemapUrl), "Missing canonical sitemap declaration");

  function canFetch(agent, path) {
    const name = agent.toLowerCase();
    const specific = groups.filter(({ agents }) => agents.includes(name));
    const relevant = specific.length ? specific : groups.filter(({ agents }) => agents.includes("*"));
    const matches = relevant.flatMap(({ rules }) => rules).filter(({ pattern }) => {
      const terminal = pattern.endsWith("$");
      const source = (terminal ? pattern.slice(0, -1) : pattern).split("*")
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
      return new RegExp(`^${source}${terminal ? "$" : ""}`).test(path);
    });
    matches.sort((a, b) => b.pattern.length - a.pattern.length || Number(b.allow) - Number(a.allow));
    return matches[0]?.allow ?? true;
  }

  const paths = ["/", "/privacy", "/styles.css", "/main.js", "/favicon.svg"];
  for (const agent of ["*", ...Object.keys(crawlerAgents), "Claude-SearchBot"]) {
    for (const path of paths) assert.ok(canFetch(agent, path), `${agent} must be able to crawl ${path}`);
  }
  for (const agent of ["GPTBot", "ClaudeBot", "Google-Extended"]) {
    for (const path of pages.keys()) assert.ok(!canFetch(agent, path), `${agent} must disallow ${path}`);
  }
}

test("SEO source: every canonical page has initial HTML, share metadata, and local icons", async () => {
  const titles = new Set();
  for (const [path, file] of pages) {
    const html = await readSite(file);
    const { title, image, links } = assertIndexableHtml(html, path);
    titles.add(title);
    const imageUrl = new URL(image);
    assert.equal(imageUrl.origin, canonicalOrigin);
    for (const href of [imageUrl.pathname, ...links.filter(({ rel }) => ["icon", "apple-touch-icon"].includes(rel))
      .map(({ href }) => new URL(href, canonicalOrigin).pathname)]) {
      await access(new URL(href.slice(1), site));
    }
    if (path === "/") assertHomeEntities(html);
  }
  assert.equal(titles.size, pages.size, "Page titles must be distinct");
});

test("SEO source: crawler policy and sitemap match the production canonical URLs", async () => {
  assertRobots(await readSite("robots.txt"));
  assertSitemap(await readSite("sitemap.xml"));
});

test("SEO source: missing page cannot be indexed and the privacy URL has a permanent redirect", async () => {
  const missing = await readSite("404.html");
  assert.equal(tags(missing, "main").length, 1);
  assert.equal(tags(missing, "h1").length, 1);
  assert.ok(tags(missing, "meta").some(({ name, content }) => name === "robots" && hasNoindex(content)));
  assert.ok(tags(missing, "a").some(({ href }) => href === "/"));
  assert.match(await readSite("_redirects"), /^\/privacy\.html[ \t]+\/privacy[ \t]+(?:301|308)\s*$/m);
});

test("SEO source: initial HTML navigation uses canonical paths and intact fragments", async () => {
  const html = new Map(await Promise.all([...pages].map(async ([path, file]) => [path, await readSite(file)])));
  assert.ok(tags(html.get("/"), "a").some(({ href }) => href === "/privacy"));
  for (const [path, document] of html) {
    for (const { href } of tags(document, "a")) {
      if (!href) continue;
      const target = new URL(href, canonicalOrigin + path);
      if (target.origin !== canonicalOrigin) continue;
      assert.ok(html.has(target.pathname), `Noncanonical or missing internal page: ${path} -> ${href}`);
      if (target.hash) {
        const id = decodeURIComponent(target.hash.slice(1));
        const ids = [...html.get(target.pathname).matchAll(/\bid=["']([^"']+)["']/g)].map(([, value]) => value);
        assert.ok(ids.includes(id), `Missing fragment target: ${path} -> ${href}`);
      }
    }
  }
});

// Run with MEETGLOSS_SEO_LIVE=1 after deployment. Use MEETGLOSS_SEO_ORIGIN for
// an isolated preview. Preview checks still require production canonical URLs.
const live = process.env.MEETGLOSS_SEO_LIVE === "1";
const liveOrigin = new URL(process.env.MEETGLOSS_SEO_ORIGIN || canonicalOrigin).origin;
const production = liveOrigin === canonicalOrigin;

async function request(path, { userAgent, origin = liveOrigin, method = "GET" } = {}) {
  const url = new URL(path, origin);
  const response = await fetch(url, {
    method,
    redirect: "manual",
    signal: AbortSignal.timeout(12_000),
    headers: userAgent ? { "User-Agent": userAgent } : {},
  }).catch((error) => { throw new Error(`${method} ${url}: ${error.message}`, { cause: error }); });
  const type = response.headers.get("content-type") ?? "";
  const indexing = response.headers.get("x-robots-tag") ?? "";
  assert.notEqual(response.headers.get("cf-mitigated"), "challenge", `${method} ${url} received a Cloudflare challenge`);
  return { response, type, indexing, url };
}

function assertResponse({ response, type, url }, status, contentType) {
  assert.equal(response.status, status, `${url} returned HTTP ${response.status}`);
  if (contentType) assert.match(type, contentType, `${url} returned Content-Type ${type || "(missing)"}`);
}

function assertRedirect({ response, url }, to) {
  assert.ok([301, 308].includes(response.status), `${url} returned ${response.status}, expected permanent redirect`);
  const location = response.headers.get("location");
  assert.ok(location, `${url} did not return Location`);
  assert.equal(new URL(location, url).href, to);
}

for (const path of pages.keys()) {
  test(`SEO live: ${path} serves indexable initial HTML on GET and HEAD`, { skip: !live }, async (t) => {
    const [get, head] = await Promise.all([request(path), request(path, { method: "HEAD" })]);
    assertResponse(get, 200, /^text\/html\b/i);
    assertResponse(head, 200, /^text\/html\b/i);
    if (production) assert.match(get.response.headers.get("strict-transport-security") ?? "", /\bmax-age=\d+/);
    if (production) assert.ok(!hasNoindex(get.indexing), `${path} returned X-Robots-Tag ${get.indexing}`);
    if (production) assert.ok(!hasNoindex(head.indexing), `${path} HEAD returned X-Robots-Tag ${head.indexing}`);
    const html = await get.response.text();
    t.diagnostic(`${get.url} | GET ${get.response.status} | HEAD ${head.response.status} | ${get.type} | X-Robots-Tag ${get.indexing || "(absent)"}`);
    assertIndexableHtml(html, path);
    if (path === "/") assertHomeEntities(html);
  });
}

for (const [path, type, verify] of [
  ["/robots.txt", /^text\/plain\b/i, assertRobots],
  ["/sitemap.xml", /^(?:application|text)\/xml\b/i, assertSitemap],
]) {
  test(`SEO live: ${path} serves the expected content type and body`, { skip: !live }, async () => {
    const result = await request(path);
    assertResponse(result, 200, type);
    verify(await result.response.text());
  });
}

for (const [from, to, productionOnly] of [
  ["/index.html", liveOrigin + "/", false],
  ["/privacy.html", liveOrigin + "/privacy", false],
  ["/privacy.html?lang=en", liveOrigin + "/privacy?lang=en", false],
  ["https://www.meetgloss.com/", canonicalOrigin + "/", true],
  ["http://meetgloss.com/", canonicalOrigin + "/", true],
  ["http://www.meetgloss.com/", canonicalOrigin + "/", true],
]) {
  test(`SEO live: ${from} permanently redirects to ${to}`, { skip: !live || (productionOnly && !production) }, async () => {
    const result = await request(from);
    assertRedirect(result, to);
    await result.response.body?.cancel();
  });
}

test("SEO live: Pages alias redirects to MeetGloss or is excluded from search", { skip: !live || !production }, async (t) => {
  const result = await request("https://gloss-meet-site.pages.dev/");
  if (result.response.status === 200) {
    assert.ok(hasNoindex(result.indexing), `${result.url} is indexable, expected a permanent redirect or X-Robots-Tag noindex`);
    t.diagnostic(`${result.url} | 200 with X-Robots-Tag ${result.indexing}`);
  } else {
    assertRedirect(result, canonicalOrigin + "/");
  }
  await result.response.body?.cancel();
});

test("SEO live: unknown URLs return a genuine 404", { skip: !live }, async () => {
  const result = await request("/seo-check-nonexistent-meetgloss-page");
  assertResponse(result, 404);
  await result.response.body?.cancel();
});

test("SEO live: favicon, social card, styles and module are served with the right media types", { skip: !live }, async () => {
  const assets = [["/favicon.svg", /^image\/svg\+xml\b/i], ["/apple-touch-icon.png", /^image\/png\b/i],
    ["/og.png", /^image\/png\b/i], ["/styles.css", /^text\/css\b/i], ["/main.js", /^(?:application|text)\/javascript\b/i]];
  for (const [path, type] of assets) {
    const result = await request(path);
    assertResponse(result, 200, type);
    assert.ok((await result.response.arrayBuffer()).byteLength > 0, `${path} has an empty body`);
  }
});

for (const [agent, userAgent] of Object.entries(crawlerAgents)) {
  test(`SEO live: simulated ${agent} can read both public pages`, { skip: !live }, async (t) => {
    const titles = new Set();
    for (const path of pages.keys()) {
      const result = await request(path, { userAgent });
      assertResponse(result, 200, /^text\/html\b/i);
      if (production) assert.ok(!hasNoindex(result.indexing), `${path} returned X-Robots-Tag ${result.indexing}`);
      const html = await result.response.text();
      const [, title] = html.match(/<title\b[^>]*>([^<]+)<\/title>/i) ?? [];
      assert.ok(title && tags(html, "main").length === 1 && tags(html, "h1").length === 1,
        `${result.url} did not return the initial product-page HTML`);
      titles.add(title);
      t.diagnostic(`${result.url} | ${result.response.status} | ${title}`);
    }
    assert.equal(titles.size, pages.size, `${agent} must receive distinct page content`);
  });
}

for (const origin of ["https://try.meetgloss.com", "https://app.meetgloss.com"]) {
  test(`SEO live: ${origin} does not compete with the public pages in search`, { skip: !live || !production }, async () => {
    const result = await request("/", { origin });
    assertResponse(result, 200, /^text\/html\b/i);
    assert.ok(hasNoindex(result.indexing), `${result.url} returned X-Robots-Tag ${result.indexing || "(absent)"}`);
    await result.response.body?.cancel();
  });
}
