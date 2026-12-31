// AI provider chain, free-first. Server-side selection only; clients never
// pick a provider or model.
//
// 1. Cloudflare Workers AI via Pages Functions binding env.AI — free
//    10,000 Neurons/day (UTC reset), no API key. Model verified against
//    Cloudflare docs 2026-12-31: @cf/zai-org/glm-4.7-flash.
//    (@cf/qwen/qwen3-30b-a3b-fp8 was on Cloudflare's planned-deprecation
//    list, so GLM-4.7-Flash is the default; override with WORKERS_AI_MODEL.)
// 2. Zhipu glm-4.7-flash free tier via ZHIPU_API_KEY secret
//    (OpenAI-compatible https://open.bigmodel.cn/api/paas/v4).
// 3. DeepSeek via DEEPSEEK_API_KEY secret, only if set (paid fallback).
//
// A provider that errors, is rate-limited/quota-exhausted, or returns
// unparseable JSON falls through to the next one.

export const SYSTEM_PROMPT =
  "You are a precise English-reading tutor for Chinese learners. " +
  "Always reply with a single valid JSON object only, no markdown fences.";

export const DEFAULT_WORKERS_AI_MODEL = "@cf/zai-org/glm-4.7-flash";
export const DEFAULT_ZHIPU_MODEL = "glm-4.7-flash";
export const DEFAULT_DEEPSEEK_MODEL = "deepseek-flash";

export function providerChain(env) {
  const chain = [];
  if (env.AI && typeof env.AI.run === "function") chain.push("workers-ai");
  if (env.ZHIPU_API_KEY) chain.push("zhipu");
  if (env.DEEPSEEK_API_KEY) chain.push("deepseek");
  return chain;
}

// Extract a JSON object from model text: tolerate markdown fences, <think>
// blocks, and prose around the object.
export function parseModelJson(text) {
  if (text && typeof text === "object") return text;
  if (typeof text !== "string") throw new Error("empty model output");
  const cleaned = text
    .replace(/<think>[\s\S]*?<\/think>/gi, " ")
    .replace(/```(?:json)?/gi, " ")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch { /* fall through to brace extraction */ }
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
  throw new Error("unparseable model output");
}

function usageOf(data) {
  const u = data?.usage ?? {};
  return {
    inputTokens: u.prompt_tokens ?? u.input_tokens ?? 0,
    outputTokens: u.completion_tokens ?? u.output_tokens ?? 0,
  };
}

async function callWorkersAi(env, built) {
  const model = env.WORKERS_AI_MODEL || DEFAULT_WORKERS_AI_MODEL;
  const result = await env.AI.run(model, {
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: built.prompt },
    ],
    // GLM-4.7-Flash is a thinking model: reasoning tokens count against
    // max_tokens, so give headroom or the JSON answer gets truncated to
    // empty fields (observed live 2026-12-31: 600/600 tokens, empty JSON).
    max_tokens: built.maxTokens + 2000,
    temperature: 0.3,
    chat_template_kwargs: { enable_thinking: false },
  });
  // Binding response shapes vary by model: { response }, OpenAI-style
  // { choices: [...] }, or a bare object/string.
  const text =
    result?.response ??
    result?.choices?.[0]?.message?.content ??
    result;
  return { parsed: parseModelJson(text), usage: usageOf(result), provider: "workers-ai", model };
}

async function callOpenAiCompatible(fetchImpl, { url, apiKey, model, built, extra }) {
  const upstream = await fetchImpl(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: built.prompt },
      ],
      response_format: { type: "json_object" },
      max_tokens: built.maxTokens,
      temperature: 0.3,
      ...extra,
    }),
  });
  if (!upstream.ok) throw new Error(`upstream ${upstream.status}`);
  const data = await upstream.json();
  const content = data?.choices?.[0]?.message?.content;
  return { parsed: parseModelJson(content), usage: usageOf(data), model };
}

// Try each configured provider in order. fetchImpl is injectable for tests.
export async function callAi(env, built, fetchImpl = fetch) {
  const chain = providerChain(env);
  if (!chain.length) {
    const err = new Error("no AI provider configured");
    err.code = "no_provider";
    throw err;
  }
  let lastError;
  const usable = (r) => {
    const ok = built.fields.some((f) => {
      const v = r.parsed?.[f];
      return (typeof v === "string" && v.trim()) || (Array.isArray(v) && v.length);
    });
    if (!ok) throw new Error("empty model fields");
    return r;
  };
  for (const provider of chain) {
    try {
      if (provider === "workers-ai") return usable(await callWorkersAi(env, built));
      if (provider === "zhipu") {
        const r = await callOpenAiCompatible(fetchImpl, {
          url: "https://open.bigmodel.cn/api/paas/v4/chat/completions",
          apiKey: env.ZHIPU_API_KEY,
          model: env.ZHIPU_MODEL || DEFAULT_ZHIPU_MODEL,
          built,
          // GLM-4.7-Flash is a thinking model; disable thinking so the
          // token budget goes to the answer, not reasoning_content.
          extra: { thinking: { type: "disabled" } },
        });
        return usable({ ...r, provider });
      }
      const r = await callOpenAiCompatible(fetchImpl, {
        url: "https://api.deepseek.com/chat/completions",
        apiKey: env.DEEPSEEK_API_KEY,
        model: env.DEEPSEEK_MODEL || DEFAULT_DEEPSEEK_MODEL,
        built,
        extra: {},
      });
      return usable({ ...r, provider });
    } catch (e) {
      lastError = e; // quota exhausted / error / bad JSON → next provider
    }
  }
  throw lastError ?? new Error("all AI providers failed");
}
