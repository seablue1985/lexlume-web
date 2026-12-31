// POST /api/fetch — fetch a public article URL and extract readable text.
// Used for recommendation full text and paste-a-link import.
import { validateFetchUrl, extractArticle, LIMITS } from "./_core.js";
import { json, checkInvite, checkLimit, LIMIT_MESSAGE } from "./_guard.js";

interface Env {
  INVITE_CODE?: string;
  RATE_KV?: KVNamespace;
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (!checkInvite(request, env)) return json({ error: "invite_required" }, 401);
  let body: { url?: unknown };
  try {
    body = (await request.json()) as { url?: unknown };
  } catch {
    return json({ message: "请求格式不对。" }, 400);
  }
  const url = typeof body.url === "string" ? validateFetchUrl(body.url.trim()) : null;
  if (!url) return json({ message: "这个链接不支持导入，检查一下再试。" }, 400);
  if (!(await checkLimit(request, env, "fetch", LIMITS.fetch)))
    return json({ message: LIMIT_MESSAGE }, 429);

  let res: Response;
  try {
    res = await fetch(url, {
      headers: { "user-agent": "Mozilla/5.0 (compatible; LexlumeReader/0.1)" },
      redirect: "follow",
    });
  } catch {
    return json({ message: "抓取失败，检查链接或稍后再试。" }, 502);
  }
  if (!res.ok) return json({ message: `原站返回 ${res.status}，可能有付费墙或防抓取。` }, 502);
  const type = res.headers.get("content-type") ?? "";
  if (!type.includes("html") && !type.includes("text"))
    return json({ message: "这个链接不是网页文章，无法导入。" }, 400);
  const html = (await res.text()).slice(0, 2_000_000);
  const article = extractArticle(html, url);
  if (!article.sections.length)
    return json({ message: "没抓到正文（可能有付费墙），可以去原站读。" }, 422);
  return json(article);
};
