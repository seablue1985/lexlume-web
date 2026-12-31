// Invite-code gate + per-IP daily rate limits.
// Limits use the RATE_KV binding when configured (accurate across isolates);
// otherwise an in-memory counter per isolate (best effort, fine for a small
// friend trial). Set INVITE_CODE secret to require a code; unset = open.

const memory = new Map();

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status, headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export function checkInvite(request, env) {
  if (!env.INVITE_CODE) return true;
  return request.headers.get("x-invite-code") === env.INVITE_CODE;
}

export async function checkLimit(request, env, action, limit) {
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  const day = new Date().toISOString().slice(0, 10);
  const key = `rl:${day}:${ip}:${action}`;
  if (env.RATE_KV) {
    const current = Number((await env.RATE_KV.get(key)) ?? 0);
    if (current >= limit) return false;
    await env.RATE_KV.put(key, String(current + 1), { expirationTtl: 90000 });
    return true;
  }
  const current = memory.get(key) ?? 0;
  if (current >= limit) return false;
  memory.set(key, current + 1);
  if (memory.size > 10000) memory.clear();
  return true;
}

export const LIMIT_MESSAGE = "今天这个功能的使用次数到上限了，明天再来。";
