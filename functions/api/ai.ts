// POST /api/ai — templated AI actions proxied to DeepSeek.
// The API key lives only in the DEEPSEEK_API_KEY Pages secret.
import { buildRequest, pickFields, LIMITS } from "./_core.js";
import { json, checkInvite, checkLimit, LIMIT_MESSAGE } from "./_guard.js";

interface Env {
  DEEPSEEK_API_KEY?: string;
  DEEPSEEK_MODEL?: string;
  INVITE_CODE?: string;
  RATE_KV?: KVNamespace;
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (!checkInvite(request, env)) return json({ error: "invite_required" }, 401);
  if (!env.DEEPSEEK_API_KEY)
    return json({ message: "AI 还没配置好（缺 DEEPSEEK_API_KEY），请联系分享者。" }, 503);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ message: "请求格式不对。" }, 400);
  }
  const action = typeof body.action === "string" ? body.action : "";
  let built;
  try {
    built = buildRequest(action, body);
  } catch {
    return json({ message: "不支持的操作或输入不完整。" }, 400);
  }
  if (!(await checkLimit(request, env, action, LIMITS[action] ?? 10)))
    return json({ message: LIMIT_MESSAGE }, 429);

  const upstream = await fetch("https://api.deepseek.com/chat/completions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${env.DEEPSEEK_API_KEY}`,
    },
    body: JSON.stringify({
      model: env.DEEPSEEK_MODEL || "deepseek-flash",
      messages: [
        { role: "system", content: "You are a precise English-reading tutor for Chinese learners. Always reply with a single valid JSON object only, no markdown fences." },
        { role: "user", content: built.prompt },
      ],
      response_format: { type: "json_object" },
      max_tokens: built.maxTokens,
      temperature: 0.3,
    }),
  });
  if (!upstream.ok) {
    return json({ message: "AI 服务暂时不可用，稍后再试。" }, 502);
  }
  const data = (await upstream.json()) as {
    choices?: { message?: { content?: string } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(data.choices?.[0]?.message?.content ?? "{}") as Record<string, unknown>;
  } catch {
    return json({ message: "AI 返回格式异常，再试一次。" }, 502);
  }
  return json({
    ...pickFields(parsed, built.fields),
    _usage: {
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
    },
  });
};
