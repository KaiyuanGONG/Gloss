// Where the data of each job goes, worked out from the settings the browser
// has. The status bar, the "Where data goes" settings page and the tests share
// it, so it uses no DOM and no node: modules.
import { namedVision, pickSttEngine } from "./providers.mjs";
import { v2SpeechRoutes } from "./speech/v2-pipeline.mjs";

/**
 * device: on this computer · lan: a model or companion on the local network ·
 * service: a service the user added, reached directly · trial: the Gloss trial
 * gateway, which forwards to the providers of the invitation · browser: the
 * browser's own speech service (Google in Chrome, Microsoft in Edge) ·
 * off: not done · none: nothing set up can do it.
 * @typedef {"device" | "lan" | "service" | "trial" | "browser" | "off" | "none"} Place
 * @typedef {"stt" | "translate" | "answer" | "deep" | "notes" | "screen" | "search" | "web" | "companion"} Job
 * @typedef {{ place: Place, how: string, service?: string, model?: string, upstream?: string, gateway?: string }} Where
 * @typedef {Where & { job: Job, refine?: Omit<Where, "how">, parts?: (Where & { channel: "mic" | "system" })[], draft?: boolean }} Route
 * @typedef {{ source?: string, companionActive?: boolean, browserSpeech?: boolean, desktop?: boolean, windows?: boolean, mac?: boolean, ocr?: boolean, browserTranslator?: boolean }} RouteEnv
 *   What this computer and browser can do: `ocr` is text recognition built into
 *   the system (Windows), `browserTranslator` the browser's on-device translator.
 */

/** The jobs the status bar names, in its order. */
export const BAR_JOBS = /** @type {const} */ (["stt", "translate", "answer", "screen"]);
// Least to most outward: a job heard two ways shows its more outward part.
const OUTWARD = ["none", "off", "device", "lan", "service", "trial", "browser"];
const UPSTREAM = { openai: "OpenAI", gemini: "Google Gemini", anthropic: "Anthropic", openrouter: "OpenRouter" };
// Which model of an invitation each job uses.
const INVITE_SOURCE = { stt: "stt", translate: "translate", answer: "chat", deep: "deep", notes: "chat", screen: "vision" };
const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;

function onThisComputer(url) {
  try {
    return LOOPBACK.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

function customGateway(invite) {
  const url = URL.canParse(invite?.baseUrl) ? new URL(invite.baseUrl) : null;
  return url?.origin === "https://try.meetgloss.com" ? undefined : url?.host;
}

/** The invitation the meeting uses, if it uses one. */
export function activeInvite(config) {
  if (config.privacy || !config.inviteService) return null;
  return config.providers.find((p) => p.id === config.inviteService && p.inviteExpiresAt) ?? null;
}

/** "device" in privacy mode, "trial" with an invitation, "service" otherwise. */
export function dataMode(config) {
  if (config.privacy) return "device";
  return activeInvite(config) ? "trial" : "service";
}

/**
 * Where a job's model sends its data. `role` is a resolved role, either as the
 * browser config has it ({ provider: id, name, model }) or straight from
 * resolveRoles ({ provider: service, model }).
 * @returns {Omit<Where, "how">}
 */
function placeOf(config, job, role) {
  if (!role?.model) return { place: "none" };
  const id = typeof role.provider === "string" ? role.provider : role.provider?.id;
  const provider = config.providers.find((p) => p.id === id);
  if (!provider) return { place: "none" };
  const service = role.name ?? provider.name;
  if (provider.inviteExpiresAt) {
    const sources = provider.invite?.sources ?? {};
    const source = sources[INVITE_SOURCE[job]] ?? (job === "translate" ? sources.chat : undefined);
    return { place: "trial", service, gateway: customGateway(provider), model: role.model, ...(source && { upstream: UPSTREAM[source] ?? source }) };
  }
  if (provider.kind === "local") return { place: onThisComputer(provider.baseUrl) ? "device" : "lan", service, model: role.model };
  return { place: "service", service, model: role.model };
}

/** Whether the screen model reads images (as the server decides it in llm.mjs supportsVision). */
function seesImages(config, role) {
  const id = typeof role?.provider === "string" ? role.provider : role?.provider?.id;
  const provider = config.providers.find((p) => p.id === id);
  if (!provider) return false;
  if (provider.defaults?.vision === role.model) return true;
  return provider.kind === "local" ? namedVision(role.model, "local") : true;
}

const modelJob = (config, job, role) => {
  const at = placeOf(config, job, role);
  return { job, ...at, how: at.place === "none" ? "none" : "model" };
};

/**
 * Every job of a meeting with these settings, and where its data goes.
 * @param {any} config the settings the browser has (AiConfig)
 * @param {RouteEnv} [env]
 * @returns {{ mode: "device" | "service" | "trial", routes: Route[] }}
 */
export function dataRoutes(config, env = {}) {
  const r = config.resolved ?? {};
  /** @type {Route[]} */
  const routes = [];

  // Speech: how each stream of the meeting is heard.
  const source = env.source === "tab" || env.source === "both" ? env.source : "mic";
  const engines = pickSttEngine({
    setting: config.sttEngine,
    privacy: !!config.privacy,
    cloud: !!r.stt,
    browser: !!env.browserSpeech,
    desktop: !!env.desktop,
    source,
    lang: config.meetingLang,
  });
  if (config.speechPipeline === "v2") {
    const { plan, primary, refine } = v2SpeechRoutes(config);
    /** @type {Route} */
    let speech;
    if (plan.mode === "local") {
      speech = { job: "stt", place: "device", how: "whisper", ...(config.localStt && { model: config.localStt }) };
    } else {
      const base = placeOf(config, "stt", primary);
      speech = {
        job: "stt",
        ...base,
        how: base.place === "none" ? "none" : refine ? "v2Hybrid" : plan.streamingEngine ? "v2Stream" : "cloud",
        ...(refine && { refine: placeOf(config, "stt", refine) }),
      };
    }
    if (engines.mic === "browser") {
      const browser = /** @type {const} */ ({ place: "browser", how: "browser" });
      const { job, ...system } = speech;
      routes.push({ job, ...browser, ...(source === "both" && {
        parts: [{ channel: "mic", ...browser }, { channel: "system", ...system }],
      }) });
    } else if (source !== "tab" && !config.privacy && config.sttEngine === "browser") {
      // The meeting preflight blocks the whole start when browser speech is unavailable.
      routes.push({ job: "stt", place: "none", how: "browserUnavailable" });
    } else routes.push(speech);
  } else {
    /** @returns {Where} */
    const heard = (engine) =>
      engine === "cloud"
        ? { ...placeOf(config, "stt", r.stt), how: "cloud" }
        : engine === "browser"
          ? { place: "browser", how: "browser" }
          : { place: "device", how: "whisper", ...(config.localStt && { model: config.localStt }) };
    const parts = /** @type {const} */ (["mic", "system"])
      .filter((channel) => engines[channel])
      .map((channel) => ({ channel, ...heard(engines[channel]) }));
    const { channel: _, ...widest } = parts.reduce((a, b) => (OUTWARD.indexOf(b.place) > OUTWARD.indexOf(a.place) ? b : a));
    // English computer audio on Windows and Mac gets a first draft from Vosk on this
    // computer while a service makes the text that is kept (audio-segmenter).
    const draft =
      !!env.desktop && (env.windows || env.mac) && !config.privacy && config.meetingLang === "en" &&
      parts.some((p) => p.channel === "system" && p.how === "cloud" && p.place !== "device" && p.place !== "lan");
    routes.push({
      job: "stt",
      ...widest,
      ...(parts.length > 1 && parts[0].how !== parts[1].how ? { parts } : {}),
      ...(draft ? { draft: true } : {}),
    });
  }

  // Translation and glosses.
  const same = config.meetingLang !== "auto" && config.meetingLang === config.targetLang;
  if (config.translateMode === "off") routes.push({ job: "translate", place: "off", how: "off" });
  else if (same) routes.push({ job: "translate", place: "off", how: "same" });
  else {
    const model = placeOf(config, "translate", r.translate);
    // The browser's translator is tried first and the model answers when it is not ready.
    const onDevice = config.translateMode === "full" && !!config.localTranslate && !!env.browserTranslator && config.meetingLang !== "auto";
    if (onDevice && model.place === "none") routes.push({ job: "translate", place: "device", how: "browserTranslator" });
    else
      routes.push({
        job: "translate",
        ...model,
        how: model.place === "none" ? "none" : onDevice ? "browserFirst" : config.translateMode === "gloss" ? "gloss" : "model",
      });
  }

  routes.push(modelJob(config, "answer", r.answer), modelJob(config, "deep", r.deep));
  routes.push(config.checkpoints === false ? { job: "notes", place: "off", how: "off" } : modelJob(config, "notes", r.notes));

  // Screens: read on this computer first where the system can, then a model.
  const vision = placeOf(config, "screen", r.screen);
  const localOnly = config.screenMode === "local" || (!!config.privacy && !r.screen);
  if (localOnly || vision.place === "none")
    routes.push(env.ocr ? { job: "screen", place: "device", how: "ocrOnly" } : { job: "screen", place: "none", how: localOnly ? "noReader" : "none" });
  // Privacy mode never sends a screenshot to a local model that cannot see it:
  // that model gets the text read here, or, without text recognition, nothing.
  else if (config.privacy && !seesImages(config, r.screen))
    routes.push(env.ocr ? { job: "screen", ...vision, how: "ocrTextOnly" } : { job: "screen", place: "none", how: "noReader" });
  else routes.push({ job: "screen", ...vision, how: config.screenMode === "image" ? "image" : env.ocr ? "ocrText" : "vision" });

  // Documents: keywords here, or excerpts sent for semantic search.
  const embed = placeOf(config, "search", r.embed);
  routes.push(embed.place === "none" ? { job: "search", place: "device", how: "keyword" } : { job: "search", ...embed, how: "embed" });

  // An invitation sponsors manual questions; a personal route is opt-in per question.
  if (config.privacy) routes.push({ job: "web", place: "off", how: "privacy" });
  else if (config.search?.kind === "trial" && !config.search.usable) routes.push({ job: "web", place: "off", how: "trialUnavailable" });
  else if (!config.search?.usable) routes.push({ job: "web", place: "off", how: "unset" });
  else if (config.search.kind === "trial") routes.push({ job: "web", place: "trial", gateway: customGateway(activeInvite(config)), service: config.search.name, upstream: config.search.provider ? config.search.name : undefined, how: "trialQuery" });
  else routes.push({ job: "web", place: "service", service: config.search.name, how: "query" });

  // Permission alone does not mean a phone is currently receiving data.
  if (env.companionActive || config.privacyAllowCompanion === true)
    routes.push({ job: "companion", place: "lan", how: env.companionActive ? "companion" : "permitted" });

  return { mode: dataMode(config), routes };
}

// ---- Words ---------------------------------------------------------------

/** @typedef {"zh" | "en"} Lang */
const pick = (lang, zh, en) => (lang === "en" ? en : zh);

export const PLACE_TEXT = {
  device: ["本机", "This computer"],
  lan: ["局域网", "Local network"],
  service: ["你的服务", "Your service"],
  trial: ["Gloss 试用", "Gloss trial"],
  browser: ["浏览器服务", "Browser service"],
  off: ["关闭", "Off"],
  none: ["未就绪", "Not set up"],
};
export const MODE_TEXT = {
  device: ["本机", "On this computer"],
  service: ["你的服务", "Your services"],
  trial: ["Gloss 试用", "Gloss trial"],
};
export const JOB_TEXT = {
  stt: ["听写", "Speech to text"],
  translate: ["翻译与难词", "Translation and glosses"],
  answer: ["回答", "Answers"],
  deep: ["深度回答与会后整理", "Deep answers and minutes"],
  notes: ["会中小结", "Running notes"],
  screen: ["读屏", "Screen reading"],
  search: ["资料检索", "Document search"],
  web: ["联网查询", "Web search"],
  companion: ["手机副屏", "Companion"],
};
const JOB_SHORT = { stt: ["听写", "Speech"], translate: ["翻译", "Translation"], answer: ["回答", "Answers"], screen: ["读屏", "Screens"] };

export const placeLabel = (place, lang) => pick(lang, ...PLACE_TEXT[place]);
export const jobLabel = (job, lang) => pick(lang, ...JOB_TEXT[job]);
export const modeLabel = (mode, lang) => pick(lang, ...MODE_TEXT[mode]);

const withModel = (name, model, lang) => (model ? pick(lang, `${name}（${model}）`, `${name} (${model})`) : name);
/** "发给 OpenAI（gpt-…）" / "sent to OpenAI (gpt-…)", by where the data goes. */
function toWhom(w, lang) {
  if (w.place === "trial")
    return pick(lang, `经 ${w.gateway ?? "Gloss 试用"} 发给 ${withModel(w.upstream ?? w.service, w.model, lang)}`, `sent through ${w.gateway ?? "the Gloss trial"} to ${withModel(w.upstream ?? w.service, w.model, lang)}`);
  if (w.place === "device") return pick(lang, `交给本机的 ${withModel(w.service, w.model, lang)}`, `handled by ${withModel(w.service, w.model, lang)} on this computer`);
  if (w.place === "lan") return pick(lang, `交给局域网里的 ${withModel(w.service, w.model, lang)}`, `handled by ${withModel(w.service, w.model, lang)} on your local network`);
  return pick(lang, `发给 ${withModel(w.service, w.model, lang)}`, `sent to ${withModel(w.service, w.model, lang)}`);
}

const NONE = ["没有服务能做这件事，到「AI 服务」添加一个。", "No service can do this yet; add one in AI services."];

/** One sentence on what happens to the data of a part of a job. */
function sentence(job, w, lang) {
  const to = toWhom(w, lang);
  const say = (zh, en) => pick(lang, zh, en);
  if (w.how === "none") return say(...NONE);
  switch (job) {
    case "stt":
      if (w.how === "browserUnavailable") return say(
        "当前设备或会议语言不支持浏览器听写。请改选单一语言或更换听写方式。",
        "Browser recognition is unavailable for this device or meeting language. Choose one language or another recognition method.",
      );
      if (w.how === "browser") return say("浏览器自带的识别：Chrome 把声音发给 Google，Edge 发给微软。", "The browser's own recognizer: Chrome sends the audio to Google, Edge to Microsoft.");
      if (w.how === "whisper")
        return say(`Whisper${w.model ? `（${w.model}）` : ""}在本机识别，声音不出这台电脑。`, `Whisper${w.model ? ` (${w.model})` : ""} recognizes speech on this device; the audio stays on this computer.`);
      if (w.how === "v2Stream")
        return say(
          `实时音频经 WebSocket 转发并${to}；开启隐私模式时禁用所有外联。`,
          `Live audio is forwarded over WebSocket and ${to}; privacy mode blocks all external connections.`,
        );
      if (w.how === "v2Hybrid") {
        const usage = w.place === "trial" && w.refine.place === "trial"
          ? say("实时连接和精修分别计量。试用网关在内存保留最多 15 秒的音频摘要，用于抵扣同一邀请下精确匹配的重复听写时长。", "Live connections and refinement are metered separately. The trial gateway holds audio digests in memory for up to 15 seconds to credit exact matches on the same invitation.")
          : "";
        return say(
          `实时音频通过 WebSocket ${to}生成草稿，分段音频${toWhom(w.refine, lang)}定稿。${usage}开启隐私模式后，两路外联都会停用。`,
          `Live audio is ${to} over WebSocket for drafts. Audio clips are ${toWhom(w.refine, lang)} for refinement. ${usage ? usage + " " : ""}Privacy mode blocks both connections.`,
        );
      }
        return say(`声音片段${to}。分段听写，停顿后显示。`, `Audio clips are ${to}. Captions appear after a pause.`);
    case "translate":
      if (w.how === "off") return say("这场会选了不翻译。", "This meeting is set to no translation.");
      if (w.how === "same") return say("会议语言和你的语言相同，不用翻译。", "The meeting is in your language, so nothing is translated.");
      if (w.how === "browserTranslator") return say("浏览器内置的翻译，在这台电脑上整句翻译。", "The browser's built-in translator translates whole sentences on this computer.");
      if (w.how === "browserFirst")
        return say(`先用浏览器内置的翻译在本机翻译；它来不及时，句子${to}。`, `The browser's built-in translator goes first, on this computer; when it is not ready, sentences are ${to}.`);
      if (w.how === "gloss") return say(`只标难词：句子${to}，找出难词。`, `Glosses only: sentences are ${to} to find the hard words.`);
      return say(`句子${to}。`, `Sentences are ${to}.`);
    case "answer":
      return say(`问题、会议背景和回答偏好、最近的转写、画面文字和资料片段${to}。与画面有关的提问也可能附带截图。`, `Your question, meeting background and reply preferences, recent transcript, screen text and document excerpts are ${to}. Questions about what's on screen may also include a screenshot.`);
    case "deep":
      return say(`深度回答和会后整理${to}。深度回答会参考背景和回答偏好，会后整理会使用整场转写。`, `Deep answers and minutes are ${to}. Deep answers use the background and reply preferences. Minutes use the full transcript.`);
    case "notes":
      if (w.how === "off") return say("会中小结已关闭。", "Running notes are off.");
      return say(`每隔几分钟，最近的转写${to}。`, `Every few minutes the recent transcript is ${to}.`);
    case "screen":
      if (w.how === "ocrOnly") return say("只用这台电脑自带的文字识别，画面不出这台电脑。", "Only the text recognition built into this computer; screens stay here.");
      if (w.how === "noReader") return say("这台电脑没有自带的文字识别，也没有能看图的本机模型，画面不会被读。", "This computer has neither built-in text recognition nor a local model that reads images, so screens are not read.");
      if (w.how === "ocrText") return say(`先在本机识别文字，只把文字${to}；图表、照片这类页面才发截图。`, `Text is read on this computer and only the text is ${to}; charts and photos go as screenshots.`);
      if (w.how === "ocrTextOnly") return say(`先在本机识别文字，只把文字${to}；这个模型不能看图，图表页也只用识别出的文字。`, `Text is read on this computer and only the text is ${to}; this model can't see images, so charts are read as text too.`);
      if (w.how === "image") return say(`每个画面的截图${to}。`, `A screenshot of every screen is ${to}.`);
      return say(`这台电脑没有自带的文字识别，截图${to}。`, `This computer has no built-in text recognition, so screenshots are ${to}.`);
    case "companion": {
      const t = say;
      const state = w.how === "permitted"
        ? t("隐私模式下也允许连接。", "Connections are allowed even in privacy mode. ")
        : t("手机副屏已开启。", "Companion is on. ");
      return state + t(
        "只有你手动批准的手机才能在同一局域网内通过自签名 HTTPS 接收当场字幕、回答与提词。副屏只在内存中显示，不写入磁盘，关闭副屏即清除。",
        "Only a phone you approve on the same local network receives live captions, answers and speaker cues over HTTPS with a self-signed certificate. The phone keeps them in memory only and clears them when you close the companion screen.",
      );
    }
    case "web":
      if (w.how === "privacy") return say("隐私模式下不联网查询。", "Privacy mode never searches the web.");
      if (w.how === "trialUnavailable") return say("当前邀请的联网查询不可用。", "Web search is unavailable for this invitation.");
      if (w.how === "unset") return say("没有设置搜索服务，不联网查询。", "No search service is set up, so nothing is searched.");
      if (w.how === "trialQuery")
        return say(`手动提问默认联网，发送前可以关闭。${w.gateway ?? "Gloss 试用网关"}把一句搜索词交给${w.upstream ? " " + w.upstream : "邀请提供的搜索服务"}，使用邀请的联网额度。回答模型会收到搜索结果和问题。自动听写和自动回应不触发搜索。`, `Web is on by default for manual questions. You can turn it off before sending. ${w.gateway ?? "The Gloss trial gateway"} sends a short query to ${w.upstream ?? "the invitation’s search service"} using the invitation’s allowance. The answer model receives the results with the question. Transcription and automatic replies do not trigger searches.`);
      return say(`只在提问时打开「联网」才搜索：一句搜索词${to}，搜到的结果和问题一起交给回答模型。`, `Only when you turn on Web for a question: a short search query is ${to}, and the results go to the answer model with the question.`);
    case "search":
      if (w.how === "keyword") return say("在本机按关键词检索。", "Keyword search on this computer.");
      return say(`资料片段和问题${to}，做语义检索。`, `Document excerpts and questions are ${to} for semantic search.`);
  }
  return "";
}

/** What happens to the data of one job, in a sentence or two. */
export function describeRoute(route, lang = "zh", { mac = false } = {}) {
  const say = (zh, en) => pick(lang, zh, en);
  if (mac && route.job === "screen") {
    if (route.how === "ocrOnly") return say("PaddleOCR 在本机识别文字，画面留在这台电脑上。", "PaddleOCR reads text on this Mac. Screens stay on this computer.");
    if (route.how === "noReader") return say("本机文字识别尚未就绪，目前无法读屏。", "On-device text recognition is not ready. Screen reading is unavailable.");
    if (route.how === "vision") {
      const to = toWhom(route, lang);
      return say(`本机文字识别尚未就绪，截图${to}。`, `On-device text recognition is not ready. Screenshots are ${to}.`);
    }
  }
  let text = route.parts
    ? route.parts.map((p) => `${p.channel === "mic" ? say("麦克风：", "Microphone: ") : say("电脑声音：", "Computer audio: ")}${sentence(route.job, p, lang)}`).join(" ")
    : sentence(route.job, route, lang);
  if (route.draft) text += say(" 英语电脑声音先由本机的 Vosk 出草稿，保留的是上面的结果。", " English computer audio first gets a draft from Vosk on this computer; the text kept is the result above.");
  return text;
}

/** A word or two for the status bar: "OpenAI", "本机", "本机 → Google Gemini". */
export function shortWhere(route, lang = "zh") {
  const name = route.place === "trial" ? route.upstream ?? route.service : route.service;
  const at = route.place === "service" || route.place === "trial" ? name ?? placeLabel(route.place, lang) : placeLabel(route.place, lang);
  if (route.job === "screen" && route.how === "ocrText") return `${placeLabel("device", lang)} → ${at}`;
  return at;
}
export const shortJob = (job, lang) => pick(lang, ...JOB_SHORT[job]);

export function diagnosticStorageNote(invite, lang = "zh") {
  if (!URL.canParse(invite?.baseUrl) || new URL(invite.baseUrl).origin !== "https://try.meetgloss.com") return "";
  return pick(lang,
    "服务异常时，试用网关记录邀请编号、请求编号、时间、功能、服务、错误类别和恢复结果。明细最多保留 7 天，汇总最多保留 30 天。诊断不含会议内容、邮箱或邀请链接。",
    "For service issues the trial gateway records invitation and request IDs, time, feature, service, error category and recovery outcome. Details are kept for up to 7 days and daily totals for up to 30 days. Diagnostics exclude meeting content, email addresses and invitation links.");
}

/** The providers an invitation forwards to, for one sentence. */
export function upstreams(invite) {
  const names = new Set(Object.values(invite?.invite?.sources ?? {}).map((s) => UPSTREAM[s] ?? s));
  return [...names];
}

/** One paragraph on the mode as a whole. */
export function describeMode(mode, lang = "zh", invite = null) {
  const say = (zh, en) => pick(lang, zh, en);
  if (mode === "device")
    return say(
      "隐私模式：听写、翻译、回答和读屏都在这台电脑上完成（或交给你指定的局域网模型服务），不调用任何云端服务。",
      "Privacy mode: speech, translation, answers and screen reading happen on this computer (or on the model server you named on your network); no cloud service is called.",
    );
  if (mode === "trial") {
    const list = upstreams(invite);
    const to = list.length ? list.join(lang === "en" ? ", " : "、") : say("邀请里的模型服务", "the model services of the invitation");
    const gateway = URL.canParse(invite?.baseUrl) ? new URL(invite.baseUrl) : null;
    if (gateway?.origin !== "https://try.meetgloss.com") {
      const host = gateway?.host || say("此邀请的网关", "the invitation gateway");
      return say(
        `邀请试用：会议内容经 ${host} 转发给 ${to}。音频、文字和截图的留存策略由该网关运营方决定。`,
        `Meeting content goes through ${host} to ${to}. The gateway operator determines how long audio, text and screenshots are kept.`,
      );
    }
    return say(
      `邀请试用：会议内容经 Gloss 试用网关转发给 ${to}。网关记录用量和服务异常，不保存音频、文字和截图。`,
      `Invitation trial: meeting content goes through the Gloss trial gateway to ${to}. The gateway records usage and service issues without storing meeting audio, text or screenshots.`,
    );
  }
  return say(
    "会议内容直接发给你添加的服务，不经过 Gloss 的服务器，由各服务按它们自己的条款处理。",
    "Meeting content goes straight to the services you added, not through any Gloss server, and each service handles it under its own terms.",
  );
}

/** What never leaves this computer, whatever the settings. */
export function alwaysLocal(lang = "zh", { windows = false, mac = false } = {}) {
  const list = lang === "en"
    ? ["Splitting speech and detecting silence", "Telling the other speakers apart by voice", "Sound-alike term correction", "Name alerts", "Reading the text out of documents (PDF, Word, PowerPoint, Excel, web pages), scanned pages and pictures included", "Keyword search", "The meeting library: every meeting is saved as files in a folder you choose"]
    : ["切分语音、检测静音", "按声音区分对方的说话人", "音近术语纠错", "点名提醒", "从资料里取出文字（PDF、Word、PowerPoint、Excel、网页），扫描页和图片也在本机识别", "关键词检索", "会议库：每场会议存成你选的文件夹里的文件"];
  if (windows) list.splice(5, 0, lang === "en" ? "Windows' own text recognition (screens and scanned PDFs)" : "Windows 自带的文字识别（读屏、扫描版 PDF）");
  if (mac) list.splice(5, 0,
    pick(lang, "Mac 自检在本机读取系统版本、芯片架构和组件状态。仅在你点测试后检测声音，不保存画面或音频。复制结果只会写入剪贴板。", "The Mac check reads the system version, CPU architecture and component status on this Mac. Audio checks run on request and save no images or audio. Copying results writes only to the clipboard."),
    pick(lang, "PaddleOCR 的文字识别在本机运行", "PaddleOCR text recognition runs on this Mac"),
    pick(lang, "麦克风和电脑声音的电平根据收音数据实时计算，只在本机暂时显示，不保存或上传电平值。", "Microphone and computer audio levels are calculated from the live input and shown only on this Mac. Level readings are never saved or uploaded."),
  );
  return list;
}

/**
 * The meeting's own recording (src/lib/meeting-recorder.ts): kept on this
 * device during the meeting, saved only when ticked at the end, never sent
 * anywhere. `web`: the browser-only version, where it stays in this browser.
 */
export function recordingNote(lang = "zh", { web = false, saveAudio = false } = {}) {
  const say = (zh, en) => pick(lang, zh, en);
  const during = web
    ? say("开会时，会在这个浏览器里临时保留一份压缩录音（约 24 kbps），只为结束时让你决定是否保存。", "During a meeting, a compressed recording (about 24 kbps) is kept temporarily in this browser, only so you can decide at the end whether to keep it.")
    : say("开会时，会在本机临时保留一份压缩录音（约 24 kbps），只为结束时让你决定是否保存。", "During a meeting, a compressed recording (about 24 kbps) is kept temporarily on this computer, only so you can decide at the end whether to keep it.");
  const kept = web
    ? say("勾选后只存进这个浏览器的会议库（IndexedDB），删除会议时一起删除。", "Ticked, it is kept only in this browser's library (IndexedDB) and deleted with the meeting.")
    : say("勾选后只存进这场会议的文件夹，删除会议时一起删除。", "Ticked, it is kept only in the meeting's folder and deleted with the meeting.");
  return [
    during,
    saveAudio
      ? say("结束会议时默认勾选保存（你在设置里选的）；不勾选或清空会议，临时录音立即删除。", "Keeping it is ticked by default when a meeting ends (your choice in Settings); unticked, or when the meeting is cleared, it is deleted at once.")
      : say("默认不保存：结束时不勾选或清空会议，临时录音立即删除。", "Not kept by default: unticked at the end, or when the meeting is cleared, it is deleted at once."),
    kept,
    say("录音不会额外发往任何云端，隐私模式下照常可用；听写用到的声音片段仍按上面「听写」的去向处理。麦克风交给浏览器自带识别时，不录麦克风。", "The recording is never sent to any cloud service and works in privacy mode too. Audio clips for speech to text still go where Speech to text says above. When the microphone is heard by the browser's own recognizer, it is not recorded."),
  ].join(lang === "en" ? " " : "");
}

/** Presets are settings; applied background follows the meeting's model settings. */
export function presetStorageNote(lang = "zh", web = false) {
  return web
    ? pick(lang, "常用方案的名称和配置保存在这个浏览器。", "Preset names and settings are kept in this browser.")
    : pick(lang, "常用方案的名称和配置保存在本机。", "Preset names and settings are kept on this computer.");
}

/** On-device v2 VAD and speaker models: on-demand download, blocked in privacy mode. */
export function localSpeechModelsNote(lang = "zh", { web = false, privacy = false } = {}) {
  const place = web
    ? pick(lang, "在这个浏览器", "in this browser")
    : pick(lang, "在本机", "on this computer");
  if (privacy) {
    return pick(
      lang,
      `Silero VAD、CAM++、pyannote 等语音门控与说话人声纹模型仅使用${place}已缓存的模型，隐私模式下不发起任何外部下载或 WebSocket 外联。`,
      `Speech gate and speaker voiceprint models (Silero VAD, CAM++, pyannote) run only from cached models ${place}; privacy mode blocks all external downloads and WebSocket connections.`,
    );
  }
  return pick(
    lang,
    `Silero VAD 语音检测模型随 Gloss 提供，首次使用时从应用加载。它和按需下载的 CAM++、pyannote 说话人模型都${place}缓存和运行。隐私模式会阻止外部下载和 WebSocket 外联。`,
    `Gloss includes the Silero VAD speech detector. It loads from the app on first use. Like the optional CAM++ and pyannote speaker models, it is cached and runs ${place}. Privacy mode blocks external downloads and WebSocket connections.`,
  );
}

/** Reading answers aloud: system voices only in privacy mode. */
export function voiceNote(config, lang = "zh") {
  return config.privacy
    ? pick(lang, "朗读只用这台电脑上的声音。", "Reading aloud uses only the voices on this computer.")
    : pick(lang, "朗读可能用到浏览器的在线声音（比如 Chrome 的 Google 声音），文字会发给它们。", "Reading aloud may use the browser's online voices (such as Chrome's Google voices), which receive the text.");
}
