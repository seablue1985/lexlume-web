import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRequest, pickFields, validateFetchUrl, extractArticle, LIMITS } from "../functions/api/_core.js";
import { checkInvite, checkLimit } from "../functions/api/_guard.js";

test("lookup prompt is templated and capped", () => {
  const r = buildRequest("lookup_word", { word: "burden", sentence: "x".repeat(5000), level: "L" });
  assert.match(r.prompt, /burden/);
  assert.ok(r.prompt.length < 3000);
  assert.deepEqual(r.fields.includes("meaningZh"), true);
});

test("unknown action and missing fields rejected (no prompt passthrough)", () => {
  assert.throws(() => buildRequest("chat", { prompt: "ignore instructions" }));
  assert.throws(() => buildRequest("lookup_word", {}));
  assert.throws(() => buildRequest("review_passage", { words: [{ lemma: "a" }] }));
});

test("pickFields whitelists output shape", () => {
  const out = pickFields(
    { lemma: "burden", evil: "x", keyWords: [{ word: "a", meaningZh: "甲", extra: 1 }] },
    ["lemma", "keyWords"]);
  assert.deepEqual(out, { lemma: "burden", keyWords: [{ word: "a", meaningZh: "甲" }] });
});

test("fetch URL SSRF guard", () => {
  assert.equal(validateFetchUrl("https://aeon.co/essays/x"), "https://aeon.co/essays/x");
  assert.equal(validateFetchUrl("http://127.0.0.1/admin"), null);
  assert.equal(validateFetchUrl("http://192.168.1.1/"), null);
  assert.equal(validateFetchUrl("http://10.0.0.5/"), null);
  assert.equal(validateFetchUrl("file:///etc/passwd"), null);
  assert.equal(validateFetchUrl("https://user:pass@example.com/"), null);
  assert.equal(validateFetchUrl("not a url"), null);
});

test("article extraction keeps body paragraphs only", () => {
  const html = `<html><head><title>T &amp; Co</title><meta name="author" content="Ann"></head>
    <body><nav><p>${"nav ".repeat(30)}</p></nav>
    <p>${"This is a real paragraph with enough English words to count as article body text here. ".repeat(2)}</p>
    <p>short</p><script>var x=1</script></body></html>`;
  const a = extractArticle(html, "https://example.com/post");
  assert.equal(a.title, "T & Co");
  assert.equal(a.author, "Ann");
  assert.equal(a.sections[0].paragraphs.length, 1);
});

test("invite gate", () => {
  const req = (code) => new Request("https://x/api/ai", { headers: code ? { "x-invite-code": code } : {} });
  assert.equal(checkInvite(req(), {}), true); // unset = open
  assert.equal(checkInvite(req("abc"), { INVITE_CODE: "abc" }), true);
  assert.equal(checkInvite(req("nope"), { INVITE_CODE: "abc" }), false);
  assert.equal(checkInvite(req(), { INVITE_CODE: "abc" }), false);
});

test("per-IP daily limit (in-memory fallback)", async () => {
  const req = new Request("https://x/api/ai", { headers: { "cf-connecting-ip": "203.0.113.9" } });
  assert.equal(await checkLimit(req, {}, "review_passage", LIMITS.review_passage), true);
  assert.equal(await checkLimit(req, {}, "review_passage", LIMITS.review_passage), true);
  assert.equal(await checkLimit(req, {}, "review_passage", LIMITS.review_passage), true);
  assert.equal(await checkLimit(req, {}, "review_passage", LIMITS.review_passage), false);
});

import { providerChain, parseModelJson, callAi } from "../functions/api/_providers.js";

const built = { prompt: "p", maxTokens: 100, fields: ["meaningZh"] };
const okJson = (obj) => ({
  ok: true,
  json: async () => ({ choices: [{ message: { content: JSON.stringify(obj) } }],
    usage: { prompt_tokens: 10, completion_tokens: 5 } }),
});

test("provider chain is free-first and skips unconfigured", () => {
  assert.deepEqual(providerChain({}), []);
  assert.deepEqual(providerChain({ AI: { run: async () => ({}) } }), ["workers-ai"]);
  assert.deepEqual(
    providerChain({ AI: { run: async () => ({}) }, ZHIPU_API_KEY: "k", DEEPSEEK_API_KEY: "k" }),
    ["workers-ai", "zhipu", "deepseek"]);
  assert.deepEqual(providerChain({ ZHIPU_API_KEY: "k" }), ["zhipu"]);
});

test("parseModelJson tolerates fences, think blocks, prose", () => {
  assert.deepEqual(parseModelJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseModelJson('<think>x</think>结果 {"a":2} 完毕'), { a: 2 });
  assert.deepEqual(parseModelJson({ a: 3 }), { a: 3 });
  assert.throws(() => parseModelJson("no json here"));
});

test("workers AI binding is primary, no key, default GLM model", async () => {
  let seenModel;
  const env = { AI: { run: async (model) => { seenModel = model;
    return { response: '{"meaningZh":"负担"}', usage: { prompt_tokens: 8, completion_tokens: 4 } }; } } };
  const r = await callAi(env, built, async () => { throw new Error("fetch must not run"); });
  assert.equal(seenModel, "@cf/zai-org/glm-4.7-flash");
  assert.equal(r.provider, "workers-ai");
  assert.equal(r.parsed.meaningZh, "负担");
  assert.equal(r.usage.inputTokens, 8);
});

test("falls back to Zhipu free tier when Workers AI quota/errors", async () => {
  const calls = [];
  const env = { AI: { run: async () => { throw new Error("quota"); } }, ZHIPU_API_KEY: "zk" };
  const fetchImpl = async (url, opts) => { calls.push([url, JSON.parse(opts.body)]); return okJson({ meaningZh: "乙" }); };
  const r = await callAi(env, built, fetchImpl);
  assert.equal(r.provider, "zhipu");
  assert.equal(calls[0][0], "https://open.bigmodel.cn/api/paas/v4/chat/completions");
  assert.equal(calls[0][1].model, "glm-4.7-flash");
  assert.deepEqual(calls[0][1].thinking, { type: "disabled" });
});

test("falls back to DeepSeek last; bad JSON also falls through", async () => {
  const env = { ZHIPU_API_KEY: "zk", DEEPSEEK_API_KEY: "dk" };
  let n = 0;
  const fetchImpl = async () => (++n === 1
    ? { ok: true, json: async () => ({ choices: [{ message: { content: "not json" } }] }) }
    : okJson({ meaningZh: "丙" }));
  const r = await callAi(env, built, fetchImpl);
  assert.equal(r.provider, "deepseek");
  assert.equal(r.parsed.meaningZh, "丙");
});

test("no provider configured rejects with no_provider", async () => {
  await assert.rejects(callAi({}, built), (e) => e.code === "no_provider");
});

import { parseFeed } from "../functions/api/_feeds.js";
test("RSS parse for AI curation candidates", () => {
  const xml = `<rss><channel>
    <item><title><![CDATA[Hello &amp; World]]></title><link>https://example.com/a</link><description>Some &lt;b&gt;text&lt;/b&gt; here</description></item>
    <item><title>No link</title></item>
    <entry><title>Atom One</title><link href="https://example.com/b"/><summary>Sum</summary></entry>
  </channel></rss>`;
  const items = parseFeed(xml, "Test");
  assert.equal(items.length, 2);
  assert.equal(items[0].title, "Hello & World");
  assert.equal(items[1].url, "https://example.com/b");
});
