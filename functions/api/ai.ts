// POST /api/ai — templated AI actions, free-first provider chain:
// Workers AI binding (env.AI, no key) → Zhipu free tier → DeepSeek.
// See _providers.js. Keys live only in Pages secrets.
import { buildRequest, pickFields, LIMITS } from "./_core.js";
import { json, checkInvite, checkLimit, LIMIT_MESSAGE } from "./_guard.js";
import { callAi, providerChain } from "./_providers.js";

interface Env {
  AI?: { run: (model: string, input: Record<string, unknown>) => Promise<unknown> };
  WORKERS_AI_MODEL?: string;
  ZHIPU_API_KEY?: string;
  ZHIPU_MODEL?: string;
  DEEPSEEK_API_KEY?: string;
  DEEPSEEK_MODEL?: string;
  INVITE_CODE?: string;
  RATE_KV?: KVNamespace;
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (!checkInvite(request, env)) return json({ error: "invite_required" }, 401);
  if (!providerChain(env).length)
    return json({ message: "AI 还没配置好（未绑定 Workers AI，也没有备用 key），请联系分享者。" }, 503);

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

  let result;
  try {
    result = await callAi(env, built);
  } catch {
    return json({ message: "AI 服务暂时不可用（免费额度可能用完），稍后再试。" }, 502);
  }
  return json({
    ...pickFields(result.parsed, built.fields),
    _usage: result.usage,
    _provider: result.provider,
  });
};
