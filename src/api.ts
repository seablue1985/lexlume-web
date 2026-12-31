// Standalone web version data layer.
// Everything personal (profile, shelf, vocab, highlights, progress) lives in
// this browser's localStorage — no account, nothing uploaded. The only
// server calls are /api/ai (templated AI actions, key stays server-side)
// and /api/fetch (article full-text extraction for recommendations/URLs).
import { POOL } from "./pool";

export type ApiResponse<T, K extends keyof T> = T[K] extends (
  ...args: never[]
) => Promise<infer R>
  ? R
  : never;

// ---- types (mirror the Muse version's action shapes) ----------------------
export interface Profile {
  level: string; interests: string[]; dailyGoalMin: number; fontSize: number;
  lineHeightPct: number; theme: string; inlineGloss: boolean; onboarded: boolean;
}
export interface Reco {
  id: number; title: string; url: string; source: string; topic: string;
  introZh: string; whyZh: string; difficulty: string;
  unknownRate: number | null; difficultyTier: string; readMinutes: number;
  status: string; documentId: number | null; batchDate: string;
}
export interface DocSummary {
  id: number; title: string; author: string; sourceUrl: string;
  sourceName: string; kind: string; wordCount: number; sectionCount: number;
  progressSection: number; progressFraction: number; finished: boolean;
  unknownRate: number | null; difficultyTier: string;
  lastReadAt: string | null; createdAt: string;
}
export interface VocabWord {
  id: number; word: string; lemma: string; phonetic: string; pos: string;
  meaningZh: string; explanationEn: string; exampleEn: string;
  exampleZh: string; contextSentence: string; sourceTitle: string;
  documentId: number | null; kind: string; status: string;
  intervalDays: number; reps: number; lapses: number; dueDate: string;
  createdAt: string;
}
interface Section { heading: string; paragraphs: string[] }
interface Doc extends DocSummary { sections: Section[] }
interface Highlight {
  id: number; documentId: number | null; documentTitle: string;
  sourceUrl: string; text: string; note: string; sectionIndex: number;
  createdAt: string;
}
interface UsageRow { action: string; inputTokens: number; outputTokens: number; cached: boolean; at: number }
interface Store {
  profile: Profile; documents: Doc[]; vocab: VocabWord[];
  highlights: Highlight[]; readingLog: Record<string, number>;
  recoState: Record<string, { status: string; documentId: number | null }>;
  recoOffset: number; usage: UsageRow[]; cache: Record<string, unknown>;
  curated: { date: string; key: string; items: CuratedItem[] } | null;
  nextId: number;
}

interface CuratedItem {
  title: string; url: string; source: string; topic: string;
  introZh: string; whyZh: string; difficulty: string; readMinutes: number; snippet: string;
}
const KEY = "lexlume-web-v1";
const DEFAULT_PROFILE: Profile = {
  level: "六级以上 · 冲刺 GRE 词汇",
  interests: ["经济与金融", "税务与政策", "投资与商业", "科学", "历史与人类学", "心理与认知"],
  dailyGoalMin: 15, fontSize: 20, lineHeightPct: 175, theme: "auto", inlineGloss: true, onboarded: false,
};

function load(): Store {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Store;
      // Existing users predate onboarding; don't spring it on them.
      if (parsed.profile && parsed.profile.onboarded === undefined)
        parsed.profile.onboarded = true;
      return { ...fresh(), ...parsed };
    }
  } catch { /* corrupted store -> start fresh */ }
  return fresh();
}
function fresh(): Store {
  return {
    profile: { ...DEFAULT_PROFILE }, documents: [], vocab: [], highlights: [],
    readingLog: {}, recoState: {}, recoOffset: 0, usage: [], cache: {}, nextId: 1, curated: null,
  };
}
let store = load();
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch {
    throw new Error("浏览器本地空间满了（大书/漫画图片最占地方）。删掉一本不看的书再试，或换文字版导入。");
  }
}
const nid = () => store.nextId++;
function addDays(dateStr: string, days: number): string {
  const [y = 2026, m = 1, d = 1] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}
function hashKey(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

// ---- unknown-rate estimate (same heuristic as Muse version) --------------
function lemmaVariants(lemma: string): string[] {
  const b = lemma.toLowerCase();
  return [b, `${b}s`, `${b}es`, `${b}ed`, `${b}d`, `${b}ing`,
    b.endsWith("e") ? `${b.slice(0, -1)}ing` : `${b}ing`,
    b.endsWith("y") ? `${b.slice(0, -1)}ies` : `${b}s`];
}
function vocabSets() {
  const mastered = new Set<string>(); const unmastered = new Set<string>();
  for (const r of store.vocab) {
    if (r.lemma.includes(" ")) continue;
    for (const v of lemmaVariants(r.lemma))
      (r.status === "mastered" ? mastered : unmastered).add(v);
  }
  return { mastered, unmastered };
}
function estimateUnknownRate(text: string): number | null {
  const { mastered, unmastered } = vocabSets();
  const tokens = text.toLowerCase().match(/[a-z][a-z'-]*/g) ?? [];
  if (tokens.length < 40) return null;
  let unknown = 0;
  for (const t of tokens) {
    const w = t.replace(/'s$/, "");
    if (mastered.has(w)) continue;
    if (unmastered.has(w)) { unknown += 1; continue; }
    const len = w.replace(/[-']/g, "").length;
    unknown += len <= 4 ? 0.003 : len === 5 ? 0.008 : len === 6 ? 0.015
      : len === 7 ? 0.03 : len === 8 ? 0.07 : len === 9 ? 0.13
      : len === 10 ? 0.2 : 0.3;
  }
  return Math.round((unknown / tokens.length) * 1000) / 10;
}
function difficultyTier(rate: number | null): string {
  if (rate === null) return "";
  return rate < 2 ? "轻松" : rate < 4 ? "适中" : rate < 7 ? "偏难" : "很有挑战";
}
function docSummary(d: Doc): DocSummary {
  const rate = estimateUnknownRate(
    d.sections.flatMap((s) => s.paragraphs).filter((t) => !t.startsWith("[[img")).join(" "));
  const { sections: _sections, ...rest } = d;
  return { ...rest, sectionCount: d.sections.length, unknownRate: rate, difficultyTier: difficultyTier(rate) };
}
function countWords(sections: Section[]): number {
  let n = 0;
  for (const s of sections) for (const p of s.paragraphs) {
    if (p.startsWith("[[img")) continue;
    n += p.split(/\s+/).filter(Boolean).length;
  }
  return n;
}

// ---- recommendations from the built-in pool, rotated by date ---------------
function curatedKey() {
  return `${store.profile.level}|${[...store.profile.interests].sort().join(",")}`;
}
function todaysRecos(today: string): Reco[] {
  if (store.curated && store.curated.date === today && store.curated.key === curatedKey()) {
    return store.curated.items.map((p) => {
      const state = store.recoState[p.url];
      const rate = estimateUnknownRate(`${p.title}. ${p.snippet}`);
      return {
        id: 100000 + parseInt(hashKey(p.url), 36) % 800000,
        title: p.title, url: p.url, source: p.source, topic: p.topic,
        introZh: p.introZh, whyZh: p.whyZh, difficulty: p.difficulty,
        unknownRate: rate, difficultyTier: difficultyTier(rate),
        readMinutes: p.readMinutes, status: state?.status ?? "active",
        documentId: state?.documentId ?? null, batchDate: today,
      };
    }).filter((r) => r.status !== "dismissed");
  }
  const seed = Number(today.replaceAll("-", "")) + store.recoOffset * 7;
  const interests = store.profile.interests;
  const scored = POOL.map((p, i) => ({
    p, i, score: (interests.includes(p.topic) ? 0 : 100) + ((seed + i * 37) % 97),
  })).sort((a, b) => a.score - b.score);
  // 4 from interests + 1 stretch piece outside them.
  const inside = scored.filter((s) => interests.includes(s.p.topic)).slice(0, 4);
  const outside = scored.filter((s) => !interests.includes(s.p.topic));
  // 4 from interests + 1 stretch; if chosen interests have few pool pieces
  // yet, fill up to 5 so nobody gets a near-empty home page.
  const picked = [...inside, ...outside.slice(0, Math.max(1, 5 - inside.length))];
  return picked.map(({ p, i }) => {
    const state = store.recoState[p.url];
    const rate = estimateUnknownRate(`${p.title}. ${p.snippet}`);
    return {
      id: i + 1, title: p.title, url: p.url, source: p.source, topic: p.topic,
      introZh: p.introZh, whyZh: p.whyZh, difficulty: p.difficulty,
      unknownRate: rate, difficultyTier: difficultyTier(rate),
      readMinutes: p.readMinutes, status: state?.status ?? "active",
      documentId: state?.documentId ?? null, batchDate: today,
    };
  }).filter((r) => r.status !== "dismissed");
}

// ---- server calls -----------------------------------------------------------
async function callServer(path: string, body: unknown): Promise<Record<string, unknown>> {
  const invite = localStorage.getItem("lexlume-invite") ?? "";
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(invite ? { "x-invite-code": invite } : {}) },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 401 && data.error === "invite_required") {
    const code = window.prompt("这个试用版需要邀请码，输入朋友给你的邀请码：") ?? "";
    if (code.trim()) {
      localStorage.setItem("lexlume-invite", code.trim());
      return callServer(path, body);
    }
    throw new Error("需要邀请码才能使用 AI 功能。");
  }
  if (!res.ok) throw new Error(typeof data.message === "string" ? data.message : "服务暂时不可用，稍后再试。");
  return data;
}
async function ai<T>(action: string, payload: Record<string, unknown>): Promise<T> {
  const data = await callServer("/api/ai", { action, level: store.profile.level, ...payload });
  const usage = data._usage as { inputTokens?: number; outputTokens?: number } | undefined;
  store.usage.push({
    action, inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0, cached: false, at: Date.now(),
  });
  if (store.usage.length > 5000) store.usage = store.usage.slice(-5000);
  save();
  return data as T;
}
function logCached(action: string) {
  store.usage.push({ action, inputTokens: 0, outputTokens: 0, cached: true, at: Date.now() });
  save();
}

// ---- the api surface App.tsx expects ---------------------------------------
function findRecoItem(id: number) {
  const curated = store.curated?.items.find(
    (p) => 100000 + (parseInt(hashKey(p.url), 36) % 800000) === id,
  );
  return curated ?? POOL[id - 1];
}

export const api = {
  async getHome(args: { today: string }) {
    const week = [];
    for (let i = 6; i >= 0; i--) {
      const date = addDays(args.today, -i);
      week.push({ date, seconds: store.readingLog[date] ?? 0 });
    }
    const docs = [...store.documents].sort(
      (a, b) => (b.lastReadAt ?? "").localeCompare(a.lastReadAt ?? ""));
    return {
      profile: store.profile,
      recommendations: todaysRecos(args.today),
      documents: docs.map(docSummary),
      vocabTotal: store.vocab.length,
      vocabDue: store.vocab.filter((v) => v.dueDate <= args.today && v.status !== "mastered").length,
      highlightCount: store.highlights.length,
      todaySeconds: store.readingLog[args.today] ?? 0,
      weekSeconds: week,
      status: { running: false, error: null as string | null },
    };
  },

  async updateProfile(args: Omit<Profile, "inlineGloss">) {
    store.profile = { ...store.profile, ...args };
    save();
    return { profile: store.profile };
  },

  async refreshRecommendations(args: { today: string; force: boolean }) {
    // AI curation from free long-form sources, matched to this reader's
    // interests (incl. free-text). Falls back to the built-in pool offline.
    try {
      const excludeUrls = [
        ...Object.keys(store.recoState),
        ...(store.curated?.items.map((i) => i.url) ?? []),
      ];
      const data = await callServer("/api/curate", {
        level: store.profile.level,
        interests: store.profile.interests,
        excludeUrls,
      });
      const picks = data.picks as CuratedItem[];
      if (!picks?.length) throw new Error("empty picks");
      store.curated = { date: args.today, key: curatedKey(), items: picks };
      const usage = data._usage as { inputTokens?: number; outputTokens?: number } | undefined;
      store.usage.push({
        action: "recommend_curation", inputTokens: usage?.inputTokens ?? 0,
        outputTokens: usage?.outputTokens ?? 0, cached: false, at: Date.now(),
      });
      save();
      return { status: { running: false, error: null as string | null }, count: picks.length };
    } catch (e) {
      store.recoOffset += 1;
      store.curated = null;
      save();
      if (e instanceof Error && e.message.includes("邀请码")) throw e;
      return { status: { running: false, error: null as string | null }, count: 5 };
    }
  },

  async setRecommendationStatus(args: { id: number; status: "saved" | "dismissed" | "active" }) {
    const item = findRecoItem(args.id);
    if (item) {
      store.recoState[item.url] = {
        status: args.status,
        documentId: store.recoState[item.url]?.documentId ?? null,
      };
      save();
    }
    return { ok: true };
  },

  async openRecommendation(args: { id: number }) {
    const item = findRecoItem(args.id);
    if (!item) return { documentId: null, fetching: false, error: "这篇推荐不存在了。" };
    const existing = store.documents.find((d) => d.sourceUrl === item.url);
    if (existing) return { documentId: existing.id, fetching: false, error: null };
    try {
      const data = await callServer("/api/fetch", { url: item.url });
      const sections = data.sections as Section[];
      if (!sections?.length) throw new Error("empty");
      const doc = addDocument({
        title: (data.title as string) || item.title,
        author: (data.author as string) || "",
        sourceUrl: item.url, sourceName: item.source, kind: "article", sections,
      });
      store.recoState[item.url] = { status: "opened", documentId: doc.id };
      save();
      return { documentId: doc.id, fetching: false, error: null };
    } catch {
      store.recoState[item.url] = { status: "failed", documentId: null };
      save();
      return { documentId: null, fetching: false, error: "这篇没抓到全文（可能有付费墙），可以点原文链接去原站读。" };
    }
  },

  async importUrl(args: { url: string }) {
    try {
      const data = await callServer("/api/fetch", { url: args.url });
      const sections = data.sections as Section[];
      if (!sections?.length) throw new Error("empty");
      addDocument({
        title: (data.title as string) || args.url,
        author: (data.author as string) || "",
        sourceUrl: args.url, sourceName: (data.sourceName as string) || "",
        kind: "article", sections,
      });
      return { fetching: false, error: null };
    } catch (e) {
      return { fetching: false, error: e instanceof Error ? e.message : "导入失败，检查一下链接。" };
    }
  },

  async uploadPageImage(args: { dataBase64: string; mimeType: string }) {
    // No server storage in the web version: keep the image inline as a
    // data URL in localStorage (quota-limited; see README).
    return { key: `data:${args.mimeType};base64,${args.dataBase64}` };
  },

  async importDocument(args: {
    title: string; author?: string; kind?: "article" | "book"; sections: Section[];
  }) {
    const sections = args.sections
      .map((s) => ({
        heading: s.heading,
        paragraphs: s.paragraphs.map((p) =>
          p.startsWith("[[img:key:data:") ? `[[imgurl:${p.slice(10, -2)}]]`
            : p.replace(/\[\[img/g, "[[ img")),
      }))
      .filter((s) => s.paragraphs.some((p) => p.trim().length > 0));
    if (!sections.length) throw new Error("没有读到正文内容，检查一下文件或粘贴的文字。");
    const doc = addDocument({
      title: args.title, author: args.author ?? "", sourceUrl: "",
      sourceName: "", kind: args.kind ?? "article", sections,
    });
    return { documentId: doc.id };
  },

  async getDocument(args: { id: number }) {
    const doc = store.documents.find((d) => d.id === args.id);
    if (!doc) throw new Error("这本书/文章不存在了。");
    return {
      document: { ...docSummary(doc), sections: doc.sections },
      savedWords: store.vocab.map((w) => ({
        lemma: w.lemma, meaningZh: w.meaningZh, kind: w.kind, status: w.status,
      })),
      highlights: store.highlights
        .filter((h) => h.documentId === args.id)
        .sort((a, b) => b.id - a.id)
        .map((h) => ({
          id: h.id, text: h.text, note: h.note,
          sectionIndex: h.sectionIndex, createdAt: h.createdAt,
        })),
    };
  },

  async saveProgress(args: {
    id: number; section: number; fraction: number; finished?: boolean;
    today: string; addSeconds?: number;
  }) {
    const doc = store.documents.find((d) => d.id === args.id);
    if (doc) {
      doc.progressSection = args.section;
      doc.progressFraction = args.fraction;
      doc.finished = Boolean(args.finished);
      doc.lastReadAt = new Date().toISOString();
    }
    if (args.addSeconds) {
      store.readingLog[args.today] = (store.readingLog[args.today] ?? 0) + args.addSeconds;
    }
    save();
    return { ok: true };
  },

  async deleteDocument(args: { id: number }) {
    store.documents = store.documents.filter((d) => d.id !== args.id);
    for (const k of Object.keys(store.recoState)) {
      if (store.recoState[k]?.documentId === args.id)
        store.recoState[k] = { status: "active", documentId: null };
    }
    save();
    return { ok: true };
  },

  async lookupWord(args: { word: string; sentence?: string }) {
    const key = `word:${hashKey(`${args.word.toLowerCase()}|${args.sentence ?? ""}`)}`;
    let data = store.cache[key] as Record<string, string> | undefined;
    if (data) logCached("lookup_word");
    else {
      data = await ai<Record<string, string>>("lookup_word", {
        word: args.word, sentence: args.sentence ?? "",
      });
      store.cache[key] = data;
      save();
    }
    const lemma = (data.lemma ?? args.word).toLowerCase();
    return {
      word: args.word, lemma, phonetic: data.phonetic ?? "", pos: data.pos ?? "",
      meaningZh: data.meaningZh ?? "", explanationEn: data.explanationEn ?? "",
      exampleEn: data.exampleEn ?? "", exampleZh: data.exampleZh ?? "",
      collocation: data.collocation ?? "",
      alreadySaved: store.vocab.some((v) => v.lemma === lemma),
    };
  },

  async explainSentence(args: { sentence: string }) {
    const key = `sent:${hashKey(args.sentence)}`;
    const cached = store.cache[key] as {
      translationZh: string; simplifiedEn: string; structureZh: string;
      keyWords: { word: string; meaningZh: string }[];
    } | undefined;
    if (cached) { logCached("explain_sentence"); return cached; }
    const data = await ai<typeof cached & object>("explain_sentence", { sentence: args.sentence });
    store.cache[key] = data;
    save();
    return data;
  },

  async translateParagraph(args: { paragraph: string }) {
    const key = `para:${hashKey(args.paragraph)}`;
    const cached = store.cache[key] as { translationZh: string } | undefined;
    if (cached) { logCached("translate_paragraph"); return cached; }
    const data = await ai<{ translationZh: string }>("translate_paragraph", {
      paragraph: args.paragraph,
    });
    store.cache[key] = data;
    save();
    return data;
  },

  async saveVocab(args: {
    word: string; lemma: string; phonetic?: string; pos?: string;
    meaningZh?: string; explanationEn?: string; exampleEn?: string;
    exampleZh?: string; contextSentence?: string; sourceTitle?: string;
    documentId?: number | null; today: string;
  }) {
    const lemma = args.lemma.toLowerCase();
    const existing = store.vocab.find((v) => v.lemma === lemma);
    if (existing) return { id: existing.id, alreadySaved: true };
    const row: VocabWord = {
      id: nid(), word: args.word, lemma, phonetic: args.phonetic ?? "",
      pos: args.pos ?? "", meaningZh: args.meaningZh ?? "",
      explanationEn: args.explanationEn ?? "", exampleEn: args.exampleEn ?? "",
      exampleZh: args.exampleZh ?? "", contextSentence: args.contextSentence ?? "",
      sourceTitle: args.sourceTitle ?? "", documentId: args.documentId ?? null,
      kind: lemma.includes(" ") ? "phrase" : "word", status: "new",
      intervalDays: 1, reps: 0, lapses: 0, dueDate: addDays(args.today, 1),
      createdAt: new Date().toISOString(),
    };
    store.vocab.push(row);
    save();
    return { id: row.id, alreadySaved: false };
  },

  async listVocab(args: { today: string; dueOnly?: boolean; search?: string }) {
    const q = (args.search ?? "").trim().toLowerCase();
    const all = [...store.vocab].sort(
      (a, b) => a.dueDate.localeCompare(b.dueDate) || b.id - a.id);
    const words = all.filter((w) => {
      if (args.dueOnly && (w.dueDate > args.today || w.status === "mastered")) return false;
      if (q && !w.lemma.includes(q) && !w.meaningZh.includes(q)) return false;
      return true;
    });
    return {
      words,
      dueCount: all.filter((w) => w.dueDate <= args.today && w.status !== "mastered").length,
      total: all.length,
    };
  },

  async reviewVocab(args: { id: number; grade: "forgot" | "fuzzy" | "remembered"; today: string }) {
    const row = store.vocab.find((v) => v.id === args.id);
    if (!row) throw new Error("这个词不存在了。");
    let interval: number;
    if (args.grade === "forgot") { interval = 1; row.lapses += 1; }
    else if (args.grade === "fuzzy") interval = Math.max(1, Math.round(row.intervalDays * 1.2));
    else interval = Math.min(180, Math.max(2, Math.round(row.intervalDays * 2.2)));
    row.intervalDays = interval;
    row.reps += 1;
    row.dueDate = addDays(args.today, interval);
    row.status = args.grade === "forgot" ? "new"
      : args.grade === "remembered" && interval >= 30 ? "mastered" : "learning";
    save();
    return { nextDueDate: row.dueDate, intervalDays: interval };
  },

  async deleteVocab(args: { id: number }) {
    store.vocab = store.vocab.filter((v) => v.id !== args.id);
    save();
    return { ok: true };
  },

  async exportBackup(_args: Record<string, never>) {
    return { json: JSON.stringify({ app: "lexlume-web", version: 1, exportedAt: new Date().toISOString(), store }) };
  },

  async importBackup(args: { json: string }) {
    const parsed = JSON.parse(args.json) as { app?: string; store?: Store };
    if (parsed.app !== "lexlume-web" || !parsed.store?.profile)
      throw new Error("这不是 Lexlume 的备份文件。");
    store = { ...fresh(), ...parsed.store };
    save();
    return { ok: true, vocab: store.vocab.length, documents: store.documents.length };
  },

  async exportVocab(_args: Record<string, never>) {
    const clean = (s: string) => s.replaceAll("\t", " ").replaceAll("\n", " ");
    const tsv = [...store.vocab].sort((a, b) => a.id - b.id)
      .map((w) => [
        clean(w.lemma),
        clean(`${w.phonetic} ${w.pos} ${w.meaningZh}`.trim()),
        clean(w.exampleEn), clean(w.exampleZh), clean(w.contextSentence),
      ].join("\t")).join("\n");
    return { tsv, count: store.vocab.length };
  },

  async setInlineGloss(args: { enabled: boolean }) {
    store.profile.inlineGloss = args.enabled;
    save();
    return { inlineGloss: args.enabled };
  },

  async setVocabStatus(args: { id: number; status: "new" | "learning" | "mastered"; today: string }) {
    const row = store.vocab.find((v) => v.id === args.id);
    if (row) {
      row.status = args.status;
      if (args.status === "mastered") row.dueDate = addDays(args.today, 365);
      if (args.status === "new") row.dueDate = addDays(args.today, 1);
      save();
    }
    return { ok: true, status: args.status };
  },

  async addHighlight(args: {
    documentId?: number | null; documentTitle?: string; sourceUrl?: string;
    text: string; note?: string; sectionIndex?: number;
  }) {
    const row: Highlight = {
      id: nid(), documentId: args.documentId ?? null,
      documentTitle: args.documentTitle ?? "", sourceUrl: args.sourceUrl ?? "",
      text: args.text, note: args.note ?? "",
      sectionIndex: args.sectionIndex ?? 0, createdAt: new Date().toISOString(),
    };
    store.highlights.push(row);
    save();
    return { id: row.id };
  },

  async updateHighlightNote(args: { id: number; note: string }) {
    const row = store.highlights.find((h) => h.id === args.id);
    if (row) { row.note = args.note; save(); }
    return { ok: true };
  },

  async deleteHighlight(args: { id: number }) {
    store.highlights = store.highlights.filter((h) => h.id !== args.id);
    save();
    return { ok: true };
  },

  async exportObsidian(args: { today: string }) {
    const rows = [...store.highlights].sort(
      (a, b) => a.documentTitle.localeCompare(b.documentTitle) || a.id - b.id);
    const lines = ["---", "tags: [lexlume, 划线笔记]", `exported: ${args.today}`,
      "---", "", "# Lexlume 阅光 · 划线笔记", ""];
    let current = "";
    for (const h of rows) {
      const title = h.documentTitle || "未命名来源";
      if (title !== current) {
        current = title;
        lines.push(`## ${title}`, "");
        if (h.sourceUrl) lines.push(`来源：${h.sourceUrl}`, "");
      }
      for (const para of h.text.split(/\n+/)) lines.push(`> ${para}`);
      lines.push("");
      if (h.note.trim()) lines.push(`笔记：${h.note.trim()}`, "");
      lines.push(`— ${h.createdAt.slice(0, 10)}`, "");
    }
    if (!rows.length)
      lines.push("（还没有划线。读文章时选中句子或点段落旁的「划线」即可保存。）", "");
    return { markdown: lines.join("\n"), count: rows.length };
  },

  async generateReviewPassage(args: { today: string }) {
    const weekAgo = addDays(args.today, -7);
    const all = [...store.vocab].sort((a, b) => b.id - a.id);
    const thisWeek = all.filter(
      (w) => w.status !== "mastered" && w.createdAt.slice(0, 10) >= weekAgo);
    const pool = (thisWeek.length >= 4 ? thisWeek : all.filter((w) => w.status !== "mastered"))
      .slice(0, 10);
    if (pool.length < 4) {
      return {
        title: "", passage: "", cloze: "", translationZh: "",
        answers: [] as { word: string; meaningZh: string }[],
        wordCount: pool.length,
        error: "生词还不够 4 个。先读一篇文章，存几个生词或短语，再来生成复习短文。",
      };
    }
    const data = await ai<{
      title: string; passage: string; cloze: string; translationZh: string;
      answers: { word: string; meaningZh: string }[];
    }>("review_passage", {
      words: pool.map((w) => ({ lemma: w.lemma, meaningZh: w.meaningZh })),
      interests: store.profile.interests,
    });
    return { ...data, wordCount: pool.length, error: null as string | null };
  },

  async usageStats(args: { days?: number }) {
    const days = args.days ?? 30;
    const since = Date.now() - days * 86400000;
    const rows = store.usage.filter((r) => r.at >= since);
    const byAction = new Map<string, UsageRow[]>();
    for (const r of rows) byAction.set(r.action, [...(byAction.get(r.action) ?? []), r]);
    return {
      rows: [...byAction.entries()].map(([action, list]) => {
        const paid = list.filter((r) => !r.cached);
        const inTok = paid.reduce((n, r) => n + r.inputTokens, 0);
        const outTok = paid.reduce((n, r) => n + r.outputTokens, 0);
        return {
          action, calls: list.length, cachedCalls: list.length - paid.length,
          estInputTokens: inTok, estOutputTokens: outTok,
          avgInputTokens: paid.length ? Math.round(inTok / paid.length) : 0,
          avgOutputTokens: paid.length ? Math.round(outTok / paid.length) : 0,
        };
      }).sort((a, b) => b.calls - a.calls),
      totalCalls: rows.length, sinceDays: days,
    };
  },
};

function addDocument(args: {
  title: string; author: string; sourceUrl: string; sourceName: string;
  kind: string; sections: Section[];
}): Doc {
  const doc: Doc = {
    id: nid(), title: args.title, author: args.author,
    sourceUrl: args.sourceUrl, sourceName: args.sourceName, kind: args.kind,
    wordCount: countWords(args.sections), sectionCount: args.sections.length,
    progressSection: 0, progressFraction: 0, finished: false,
    unknownRate: null, difficultyTier: "", lastReadAt: null,
    createdAt: new Date().toISOString(), sections: args.sections,
  };
  store.documents.push(doc);
  save();
  return doc;
}
