// POST /api/curate — AI picks today's articles for THIS reader's interests
// (including free-text interests they typed) from free long-form RSS sources.
// URLs come only from the fetched candidate list (picked by index), so the
// model cannot invent links. Invite-gated + rate-limited like /api/ai.
import { json, checkInvite, checkLimit, LIMIT_MESSAGE } from "./_guard.js";
import { callAi, providerChain } from "./_providers.js";
import { collectCandidates } from "./_feeds.js";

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

const str = (v: unknown, max: number) =>
  typeof v === "string" ? v.trim().slice(0, max) : "";

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (!checkInvite(request, env)) return json({ error: "invite_required" }, 401);
  if (!providerChain(env).length)
    return json({ message: "AI 还没配置好，请联系分享者。" }, 503);
  if (!(await checkLimit(request, env, "curate", 6)))
    return json({ message: LIMIT_MESSAGE }, 429);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ message: "请求格式不对。" }, 400);
  }
  const level = str(body.level, 60) || "六级水平 · 稳步提升";
  const interests = (Array.isArray(body.interests) ? body.interests : [])
    .map((x) => str(x, 40)).filter(Boolean).slice(0, 10);
  if (!interests.length) return json({ message: "先选感兴趣的领域。" }, 400);
  const exclude = new Set(
    (Array.isArray(body.excludeUrls) ? body.excludeUrls : [])
      .map((x) => str(x, 500)).filter(Boolean).slice(0, 100),
  );

  const candidates = (await collectCandidates()).filter((c) => !exclude.has(c.url));
  if (candidates.length < 5)
    return json({ message: "暂时没抓到足够的文章，稍后再试。" }, 502);

  const list = candidates
    .map((c, i) => `${i}. [${c.source}] ${c.title}${c.snippet ? ` — ${c.snippet}` : ""}`)
    .join("\n");
  const built = {
    maxTokens: 2200,
    fields: ["picks"],
    prompt:
      `You curate daily English long-form reading for a Chinese reader.\n` +
      `Reader level: ${level}. Interests (may include free-text topics they typed): ${interests.join("、")}.\n` +
      `From the candidate articles below, pick exactly 5: 4 that best match the interests ` +
      `(prefer substantive long-form over news briefs, and a difficulty the reader can handle), ` +
      `plus 1 stretch piece outside their interests to break their information bubble.\n` +
      `Candidates:\n${list}\n\n` +
      `Return JSON: {"picks":[{"index":<candidate number>,"topic":"<short Chinese topic label>",` +
      `"introZh":"<2-sentence Chinese introduction of what the article argues/shows>",` +
      `"whyZh":"<1 Chinese sentence: why this piece for this reader>",` +
      `"difficulty":"<one of: 六级可读 / 偏难·GRE词汇多 / 轻松易读>",` +
      `"readMinutes":<estimated minutes 5-25>}]}. ` +
      `Use only indexes from the list. Do not invent articles.`,
  };

  let result;
  try {
    result = await callAi(env, built);
  } catch {
    return json({ message: "AI 挑选暂时不可用（免费额度可能用完），稍后再试。" }, 502);
  }
  const rawPicks = Array.isArray(result.parsed?.picks) ? result.parsed.picks : [];
  const picks = [];
  const used = new Set<number>();
  for (const p of rawPicks) {
    const idx = Number(p?.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= candidates.length || used.has(idx)) continue;
    used.add(idx);
    const c = candidates[idx];
    picks.push({
      title: c.title,
      url: c.url,
      source: c.source,
      topic: str(p.topic, 30) || "精选长文",
      introZh: str(p.introZh, 400),
      whyZh: str(p.whyZh, 200),
      difficulty: str(p.difficulty, 30) || "六级可读",
      readMinutes: Math.min(25, Math.max(5, Number(p.readMinutes) || 12)),
      snippet: c.snippet,
    });
    if (picks.length >= 5) break;
  }
  if (!picks.length) return json({ message: "AI 没挑出合适的文章，再试一次。" }, 502);
  return json({ picks, _usage: result.usage, _provider: result.provider });
};
