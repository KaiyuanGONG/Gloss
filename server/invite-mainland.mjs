import { inviteError } from "./invite-store.mjs";

export const mainlandInviteModels = {
  stt: "qwen/qwen3-asr-0.6b",
  chat: "qwen/qwen3.6-flash",
  vision: "qwen/qwen3.6-flash",
  deep: "qwen/qwen3.6-plus",
};

const speechProviders = new Set(["primeintellect/bf16", "deepinfra/us"]);
const pricingFields = ["prompt", "completion", "request", "audio", "image"];
const MICROS_PER_DOLLAR = 1_000_000;
const unpriced = () => inviteError(503, "The invitation price is unavailable.");

function priceBounds(providers, speech) {
  const valid = speech ? speechProviders : new Set(["alibaba"]);
  if (!Array.isArray(providers) || !providers.length || providers.some(({ tag }) => !valid.has(tag)))
    throw unpriced();
  const prices = providers.flatMap(({ pricing }) => {
    if (!pricing || !Object.hasOwn(pricing, "prompt") || !Object.hasOwn(pricing, "completion"))
      throw unpriced();
    return [pricing, ...(pricing.overrides ?? []).map((tier) => ({ ...pricing, ...tier }))];
  });
  const result = {};
  for (const key of pricingFields) {
    const values = prices.map((price) => Number(price[key] ?? 0));
    if (values.some((value) => !Number.isFinite(value) || value < 0)) throw unpriced();
    result[key] = Math.max(...values);
  }
  if (speech && result.completion > 0) throw unpriced();
  return result;
}

export function createMainlandQuote(upstream, fetcher) {
  if (upstream?.baseUrl !== "https://openrouter.ai/api/v1") throw new Error("Mainland invitations require OpenRouter.");
  const catalog = new Map();

  async function pricesFor(model, speech) {
    const existing = catalog.get(model);
    if (existing?.expiresAt > Date.now()) return existing.price;
    const price = (async () => {
      const response = await fetcher(upstream.baseUrl + "/models/" + model + "/endpoints", {
        redirect: "error", signal: AbortSignal.timeout(4500),
      });
      if (!response.ok) throw unpriced();
      return priceBounds((await response.json()).data?.endpoints, speech);
    })();
    catalog.set(model, { price, expiresAt: Date.now() + 60_000 });
    try { return await price; }
    catch {
      if (catalog.get(model)?.price === price) catalog.delete(model);
      throw unpriced();
    }
  }

  return async (route, payload) => {
    const speech = route === "audio/transcriptions";
    const prices = await pricesFor(payload.model, speech);
    let cost = prices.request;
    if (speech) {
      // This catalog model charges per second of audio. The gateway already validated the PCM WAV.
      const bytes = Buffer.from(payload.input_audio.data, "base64");
      const seconds = (bytes.length - 44) / (bytes.readUInt32LE(24) * 2);
      cost += (prices.prompt + prices.audio) * Math.ceil(seconds);
    } else {
      const images = payload.messages.reduce((total, { content }) =>
        total + (Array.isArray(content) ? content.filter(({ type }) => type === "image_url").length : 0), 0);
      // UTF-8 bytes overestimate text tokens. Add space for message framing and vision tokens.
      // The image allowance covers inline bytes. Keep the actual request intact for forwarding.
      const text = JSON.stringify(payload.messages, (_key, part) => {
        if (part?.type !== "image_url" || !/^data:[^,]*;base64,/i.test(part.image_url?.url)) return part;
        return { ...part, image_url: { ...part.image_url, url: "" } };
      });
      const input = Buffer.byteLength(text) + 512 + images * 16_384;
      cost += prices.prompt * input + prices.completion * payload.max_tokens + prices.image * images;
      payload.provider = {
        only: ["alibaba"], allow_fallbacks: false,
        max_price: {
          prompt: prices.prompt * MICROS_PER_DOLLAR,
          completion: prices.completion * MICROS_PER_DOLLAR,
        },
      };
      if (payload.reasoning?.enabled === false) payload.reasoning = { effort: "none" };
    }
    return Math.max(1, Math.ceil(cost * MICROS_PER_DOLLAR * 1.1));
  };
}
