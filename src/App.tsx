import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  Bookmark,
  BookmarkCheck,
  BookMarked,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  GraduationCap,
  Home,
  Check,
  Eye,
  EyeOff,
  Library,
  Loader2,
  Pause,
  PenLine,
  Play,
  Plus,
  Radio,
  SkipBack,
  SkipForward,
  Square,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import { api, type ApiResponse } from "./api";
import { parseEbookFile, SUPPORTED_FORMATS, textToSections } from "./ebook";


type Home = ApiResponse<typeof api, "getHome">;
type Reco = Home["recommendations"][number];
type DocSummary = Home["documents"][number];
type VocabWord = ApiResponse<typeof api, "listVocab">["words"][number];
type WordLookup = ApiResponse<typeof api, "lookupWord">;
type SentenceHelp = ApiResponse<typeof api, "explainSentence">;

type Tab = "today" | "shelf" | "vocab" | "review" | "settings";

const ALL_INTERESTS = [
  "经济与金融",
  "税务与政策",
  "投资与商业",
  "科学",
  "历史与人类学",
  "心理与认知",
  "文学与小说",
  "科技与AI",
  "教育与育儿",
  "移民与海外生活",
  "健康与生活",
  "艺术与文化",
];

const LEVELS = [
  "四级水平 · 打基础",
  "六级水平 · 稳步提升",
  "六级以上 · 冲刺 GRE 词汇",
  "雅思 7 分上下 · 读原版长文",
  "接近母语 · 只查生僻词",
];

function todayStr(): string {
  return new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function speak(text: string) {
  try {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "en-US";
    u.rate = 0.92;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  } catch {
    // Speech is a nicety; ignore unsupported environments.
  }
}

function splitSentences(paragraph: string): string[] {
  const parts = paragraph.match(/[^.!?…]+[.!?…]+["'”’)]*\s*|[^.!?…]+$/g);
  return (parts ?? [paragraph]).map((s) => s.trim()).filter(Boolean);
}

function sentenceOf(paragraph: string, word: string): string {
  const sentences = splitSentences(paragraph);
  const found = sentences.find((s) => s.toLowerCase().includes(word.toLowerCase()));
  return found ?? paragraph.slice(0, 400);
}

function normalizeToken(token: string): string {
  return token.toLowerCase().replace(/^[^a-z']+|[^a-z']+$/g, "");
}

function shortGloss(meaningZh: string): string {
  const first = meaningZh
    .replace(/^[a-z]+\.\s*/i, "")
    .split(/[；;，,、/]/)[0]
    ?.trim() ?? "";
  return first.length > 7 ? `${first.slice(0, 7)}…` : first;
}

function statusLabel(status: string): string {
  return status === "mastered" ? "已掌握" : status === "learning" ? "学习中" : "生词";
}

function downloadText(filename: string, text: string, type: string) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// 预估生词率徽章：结合生词本覆盖与词长分布估算，读前判断啃不啃得动。
function DifficultyBadge(props: { rate: number | null; tier: string }) {
  if (props.rate === null || !props.tier) return null;
  const color =
    props.tier === "轻松" || props.tier === "适中"
      ? "bg-[var(--surface-alt)] text-[var(--accent)]"
      : "bg-[var(--amber-bg)] text-[var(--amber)]";
  return (
    <span
      className={`rounded-full px-2 py-0.5 font-medium ${color}`}
      title="按你的生词本覆盖和词长分布估算；2%–4% 是精读的舒适区"
    >
      生词率约 {props.rate}% · {props.tier}（预估）
    </span>
  );
}

function wordVariants(lemma: string): string[] {
  const base = lemma.toLowerCase();
  return [
    base,
    `${base}s`,
    `${base}es`,
    `${base}ed`,
    `${base}d`,
    `${base}ing`,
    base.endsWith("e") ? `${base.slice(0, -1)}ing` : `${base}ing`,
    base.endsWith("y") ? `${base.slice(0, -1)}ies` : `${base}s`,
  ];
}

export function App() {
  const queryClient = useQueryClient();
  const today = todayStr();
  const [tab, setTab] = useState<Tab>("today");
  const [openDocId, setOpenDocId] = useState<number | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [pendingRecoId, setPendingRecoId] = useState<number | null>(null);
  const [notice, setNotice] = useState("");

  const home = useQuery({
    queryKey: ["home", today],
    queryFn: () => api.getHome({ today }),
    refetchInterval: pendingRecoId ? 4000 : false,
  });

  const invalidateHome = () => queryClient.invalidateQueries({ queryKey: ["home"] });

  const refresh = useMutation({
    mutationFn: (force: boolean) => api.refreshRecommendations({ today, force }),
    onSuccess: () => {
      setNotice("今日推荐已更新。");
      void invalidateHome();
    },
    onError: () => setNotice("推荐更新失败，先看已有的这些，稍后再试。"),
  });

  const openReco = useMutation({
    mutationFn: (id: number) => api.openRecommendation({ id }),
    onSuccess: (res, id) => {
      if (res.documentId) {
        setOpenDocId(res.documentId);
      } else if (res.fetching) {
        setPendingRecoId(id);
        setNotice("正在抓取全文，好了会自动打开…");
      } else if (res.error) {
        setNotice(res.error);
      }
      void invalidateHome();
    },
    onError: () => setNotice("打开失败，可以点原文链接去原站读。"),
  });

  // When a fetched recommendation lands, open it.
  useEffect(() => {
    if (!pendingRecoId || !home.data) return;
    const reco = home.data.recommendations.find((r) => r.id === pendingRecoId);
    if (reco?.documentId) {
      setPendingRecoId(null);
      setOpenDocId(reco.documentId);
      setNotice("");
    } else if (reco?.status === "failed") {
      setPendingRecoId(null);
      setNotice("这篇没抓到全文（可能有付费墙），可以点原文链接去原站读。");
    }
  }, [home.data, pendingRecoId]);

  // First open with no recommendations: fetch today's batch automatically.
  const autoRefreshed = useRef(false);
  useEffect(() => {
    if (autoRefreshed.current || !home.data) return;
    const active = home.data.recommendations.filter((r) => r.status === "active");
    if (active.length === 0 && !home.data.status.running) {
      autoRefreshed.current = true;
      refresh.mutate(false);
    }
  }, [home.data, refresh]);

  const profile = home.data?.profile;
  const themeClass =
    profile && profile.theme !== "auto" ? `reader-${profile.theme}` : "";

  if (openDocId !== null && profile) {
    return (
      <div className={`font-ui min-h-screen bg-[var(--bg)] text-[var(--text)] ${themeClass}`}>
        <Reader
          docId={openDocId}
          profile={profile}
          today={today}
          onBack={() => {
            setOpenDocId(null);
            void invalidateHome();
          }}
        />
      </div>
    );
  }

  const due = home.data?.vocabDue ?? 0;
  const navItems: { key: Tab; label: string; icon: typeof Home; badge?: number }[] = [
    { key: "today", label: "今日推荐", icon: Home },
    { key: "shelf", label: "书架", icon: Library },
    { key: "vocab", label: "生词本", icon: BookMarked },
    { key: "review", label: "复习", icon: GraduationCap, badge: due },
    { key: "settings", label: "设置", icon: Settings },
  ];

  return (
    <div className={`font-ui min-h-screen bg-[var(--bg)] text-[var(--text)] ${themeClass}`}>
      <div className="mx-auto flex max-w-6xl">
        {/* iPad / desktop rail */}
        <aside className="sticky top-0 hidden h-screen w-56 shrink-0 flex-col gap-1 px-4 pb-6 pt-safe md:flex">
          <p className="font-reading px-2 pb-1 pt-6 text-lg font-bold">Lexlume 阅光</p>
          <p className="px-2 pb-5 text-xs text-[var(--dim)]">
            {profile ? `${profile.level} · 每日 ${profile.dailyGoalMin} 分钟` : " "}
          </p>
          {navItems.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-label={item.label}
              onClick={() => setTab(item.key)}
              className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[15px] ${
                tab === item.key
                  ? "bg-[var(--surface-alt)] font-semibold text-[var(--accent)]"
                  : "text-[var(--text)]"
              }`}
            >
              <item.icon size={20} />
              <span className="flex-1">{item.label}</span>
              {item.badge ? (
                <span className="rounded-full bg-[var(--amber)] px-2 py-0.5 text-xs font-bold text-white">
                  {item.badge}
                </span>
              ) : null}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="mt-4 flex items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-3 py-3 font-semibold text-[var(--on-accent)]"
          >
            <Plus size={18} /> 导入文章或书
          </button>
          {home.data && (
            <div className="mt-auto px-2 text-xs leading-5 text-[var(--dim)]">
              <p>
                今日已读 {Math.round(home.data.todaySeconds / 60)} / {profile?.dailyGoalMin ?? 15} 分钟
              </p>
              <p>
                生词 {home.data.vocabTotal} 个 · 待复习 {due} 个
              </p>
            </div>
          )}
        </aside>

        <main className="min-w-0 flex-1 px-4 pb-28 pt-4 md:px-8 md:pb-10 md:pt-8">
          {notice && (
            <div
              role="status"
              className="mb-4 flex items-center justify-between gap-3 rounded-xl bg-[var(--surface-alt)] px-4 py-3 text-sm"
            >
              <span>{notice}</span>
              <button type="button" aria-label="关闭提示" onClick={() => setNotice("")}>
                <X size={16} />
              </button>
            </div>
          )}

          {home.isPending && (
            <p className="flex items-center gap-2 py-16 text-[var(--dim)]">
              <Loader2 className="animate-spin" size={18} /> 正在打开阅读室…
            </p>
          )}
          {home.error && (
            <div className="py-16">
              <p className="mb-3">没能加载数据。</p>
              <button
                type="button"
                onClick={() => home.refetch()}
                className="rounded-xl bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--on-accent)]"
              >
                重新加载
              </button>
            </div>
          )}

          {home.data && tab === "today" && (
            <TodayView
              data={home.data}
              refreshing={refresh.isPending}
              pendingRecoId={pendingRecoId}
              onRefresh={() => refresh.mutate(true)}
              onOpenReco={(id) => openReco.mutate(id)}
              onOpenDoc={setOpenDocId}
              onImport={() => setImportOpen(true)}
              onGoReview={() => setTab("review")}
            />
          )}
          {home.data && tab === "shelf" && (
            <ShelfView
              documents={home.data.documents}
              onOpenDoc={setOpenDocId}
              onImport={() => setImportOpen(true)}
            />
          )}
          {home.data && tab === "vocab" && (
            <VocabView today={today} onGoReview={() => setTab("review")} onOpenDoc={setOpenDocId} />
          )}
          {home.data && tab === "review" && <ReviewView today={today} />}
          {home.data && profile && tab === "settings" && (
            <SettingsView profile={profile} onSaved={() => void invalidateHome()} />
          )}
        </main>
      </div>

      {/* Phone bottom tab bar */}
      <nav className="fixed inset-x-0 bottom-0 z-20 border-t border-[var(--border)] bg-[var(--surface)] pb-safe md:hidden">
        <div className="grid grid-cols-5">
          {navItems.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-label={item.label}
              onClick={() => setTab(item.key)}
              className={`relative flex flex-col items-center gap-0.5 py-2 text-[11px] ${
                tab === item.key ? "font-semibold text-[var(--accent)]" : "text-[var(--dim)]"
              }`}
            >
              <item.icon size={21} />
              {item.label}
              {item.badge ? (
                <span className="absolute right-1/2 top-1 translate-x-5 rounded-full bg-[var(--amber)] px-1.5 text-[10px] font-bold text-white">
                  {item.badge}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      </nav>

      {profile && !profile.onboarded && (
        <OnboardingSheet profile={profile} onDone={() => { void invalidateHome(); refresh.mutate(true); }} />
      )}
      {importOpen && (
        <ImportSheet
          onClose={() => setImportOpen(false)}
          onImported={(docId) => {
            setImportOpen(false);
            void invalidateHome();
            if (docId) setOpenDocId(docId);
            else setNotice("正在后台抓取，好了会出现在书架里。");
          }}
        />
      )}
    </div>
  );
}


// 首次打开的初始设置：朋友的兴趣和水平各不相同，先选好，推荐才对味。
function OnboardingSheet(props: { profile: Home["profile"]; onDone: () => void }) {
  const [level, setLevel] = useState(props.profile.level);
  const [interests, setInterests] = useState<string[]>([]);
  const [custom, setCustom] = useState("");
  const [goal, setGoal] = useState(props.profile.dailyGoalMin);
  const [testOpen, setTestOpen] = useState(false);
  const [known, setKnown] = useState<string[]>([]);
  const [feeling, setFeeling] = useState(0); // -1 hard, 0 ok, 1 easy
  const TEST_WORDS = ["opportunity","challenge","contribute","significant","inevitable","ambiguous","meticulous","ephemeral","ubiquitous","pragmatic","serendipity","idiosyncratic"];
  const suggested = (() => {
    const n = known.length;
    let idx = n <= 3 ? 0 : n <= 6 ? 1 : n <= 9 ? 2 : n <= 11 ? 3 : 4;
    idx = Math.min(4, Math.max(0, idx + feeling));
    return LEVELS[idx];
  })();
  const save = useMutation({
    mutationFn: (skip: boolean) =>
      api.updateProfile({
        level,
        interests: skip
          ? props.profile.interests
          : [...interests, ...(custom.trim() ? [custom.trim()] : [])],
        dailyGoalMin: goal,
        fontSize: props.profile.fontSize,
        lineHeightPct: props.profile.lineHeightPct,
        theme: props.profile.theme as "auto" | "light" | "dark" | "sepia",
        onboarded: true,
      }),
    onSuccess: () => props.onDone(),
  });
  const toggle = (tag: string) =>
    setInterests((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/45 p-0 sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-label="初始设置">
      <div className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-t-3xl bg-[var(--bg)] p-6 text-[var(--text)] sm:rounded-3xl">
        <p className="font-reading text-2xl font-bold">欢迎来到 Lexlume 阅光</p>
        <p className="mt-2 text-sm leading-6 text-[var(--dim)]">
          花 30 秒告诉我你的水平和兴趣，每日推荐就会按你的口味挑英文长文；点任何单词都能看语境释义，生词自动进生词本复习。以后随时能在「设置」里改。
        </p>
        <h2 className="mt-5 font-semibold">你的英语水平</h2>
        <div className="mt-2 flex flex-col gap-2">
          {LEVELS.map((lv) => (
            <label key={lv} className={`flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-2.5 text-sm ${level === lv ? "border-[var(--accent)] bg-[var(--surface-alt)] font-semibold" : "border-[var(--border)]"}`}>
              <input type="radio" name="onboard-level" checked={level === lv} onChange={() => setLevel(lv)} className="h-5 w-5 accent-[var(--accent)]" />
              {lv}
            </label>
          ))}
        </div>
        {!testOpen ? (
          <button type="button" onClick={() => setTestOpen(true)} className="mt-2 text-sm font-medium text-[var(--accent)]">
            不确定水平？花 1 分钟小测一下（可选，不测也行）→
          </button>
        ) : (
          <div className="mt-3 rounded-2xl bg-[var(--surface)] p-4">
            <p className="text-sm font-medium">点一点你认识的词（不用查，凭感觉）</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {TEST_WORDS.map((w) => (
                <button key={w} type="button" aria-pressed={known.includes(w)}
                  onClick={() => setKnown((prev) => prev.includes(w) ? prev.filter((x) => x !== w) : [...prev, w])}
                  className={`rounded-full px-3 py-1.5 text-sm ${known.includes(w) ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface-alt)] text-[var(--dim)]"}`}>
                  {w}
                </button>
              ))}
            </div>
            <p className="font-reading mt-4 rounded-xl bg-[var(--surface-alt)] p-3 text-[15px] leading-7">
              The city had promised that the new library would open in spring, yet by autumn the shelves were still empty. Officials blamed funding delays, while residents wondered whether the project had quietly been abandoned.
            </p>
            <p className="mt-2 text-sm">这段读起来感觉如何？</p>
            <div className="mt-1 flex gap-2">
              {([[-1, "有点难"], [0, "刚好"], [1, "挺轻松"]] as const).map(([v, label]) => (
                <button key={label} type="button" aria-pressed={feeling === v} onClick={() => setFeeling(v)}
                  className={`rounded-full px-4 py-1.5 text-sm ${feeling === v ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface-alt)] text-[var(--dim)]"}`}>
                  {label}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => setTestOpen(false)} className="mt-3 w-full rounded-xl px-4 py-2 text-sm text-[var(--dim)]">
              不测了，我自己选水平
            </button>
            <button type="button" onClick={() => setLevel(suggested as string)}
              className="mt-3 w-full rounded-xl bg-[var(--surface-alt)] px-4 py-2.5 text-sm font-semibold text-[var(--accent)]">
              建议水平：{suggested}（点这里采用）
            </button>
          </div>
        )}
        <h2 className="mt-5 font-semibold">感兴趣的领域（选 2–4 个）</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">每天还会加一篇你圈子之外的，帮你破信息茧房。</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {[...ALL_INTERESTS, ...interests.filter((t) => !ALL_INTERESTS.includes(t))].map((tag) => (
            <button key={tag} type="button" aria-pressed={interests.includes(tag)} onClick={() => toggle(tag)}
              className={`rounded-full px-4 py-2 text-sm font-medium ${interests.includes(tag) ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface-alt)] text-[var(--dim)]"}`}>
              {tag}
            </button>
          ))}
        </div>
        <input
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          placeholder="或者写下你喜欢的领域，比如：足球、烘焙、育儿心理学…"
          aria-label="自定义兴趣领域"
          className="mt-3 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm outline-none focus:border-[var(--accent)]"
        />
        <p className="mt-1 text-xs text-[var(--dim)]">写了什么，AI 就按这个方向帮你找文章。</p>
        <h2 className="mt-5 font-semibold">每天想读多久</h2>
        <div className="mt-2 flex gap-2">
          {[10, 15, 30].map((m) => (
            <button key={m} type="button" aria-pressed={goal === m} onClick={() => setGoal(m)}
              className={`rounded-full px-4 py-2 text-sm font-medium ${goal === m ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface-alt)] text-[var(--dim)]"}`}>
              {m} 分钟
            </button>
          ))}
        </div>
        <button type="button" disabled={save.isPending || (interests.length === 0 && !custom.trim())} onClick={() => save.mutate(false)}
          className="mt-6 w-full rounded-xl bg-[var(--accent)] px-4 py-3.5 font-semibold text-[var(--on-accent)] disabled:opacity-40">
          {interests.length === 0 && !custom.trim() ? "先选至少一个感兴趣的领域" : "就这样，开始阅读"}
        </button>
        <button type="button" disabled={save.isPending} onClick={() => save.mutate(true)}
          className="mt-2 w-full rounded-xl px-4 py-2.5 text-sm text-[var(--dim)]">
          先跳过，用默认推荐
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Today
// ---------------------------------------------------------------------------

function TodayView(props: {
  data: Home;
  refreshing: boolean;
  pendingRecoId: number | null;
  onRefresh: () => void;
  onOpenReco: (id: number) => void;
  onOpenDoc: (id: number) => void;
  onImport: () => void;
  onGoReview: () => void;
}) {
  const { data } = props;
  const queryClient = useQueryClient();
  const active = data.recommendations.filter((r) => ["active", "fetching", "failed"].includes(r.status));
  const saved = data.recommendations.filter((r) => r.status === "saved");
  const hero = active[0];
  const rest = active.slice(1);
  const goalMin = data.profile.dailyGoalMin;
  const todayMin = Math.round(data.todaySeconds / 60);
  const goalPct = Math.min(100, Math.round((todayMin / Math.max(1, goalMin)) * 100));
  const continueDoc = data.documents.find((d) => d.lastReadAt && !d.finished);

  const setStatus = useMutation({
    mutationFn: (args: { id: number; status: "saved" | "dismissed" | "active" }) =>
      api.setRecommendationStatus(args),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["home"] }),
    onError: () => {},
  });

  const dateLabel = new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "long",
  }).format(new Date());

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-[var(--dim)]">{dateLabel}</p>
          <h1 className="font-reading text-3xl font-bold">今天读点什么？</h1>
        </div>
        <button
          type="button"
          onClick={props.onRefresh}
          disabled={props.refreshing}
          className="flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-medium"
        >
          <RefreshCw size={15} className={props.refreshing ? "animate-spin" : ""} />
          {props.refreshing ? "正在为你挑…" : "换一批"}
        </button>
      </div>

      {/* Goal + week */}
      <section aria-label="今日阅读进度" className="mt-5 rounded-2xl bg-[var(--surface)] p-4">
        <div className="flex items-center justify-between gap-4">
          <p className="text-sm">
            今日已读 <strong className="text-lg">{todayMin}</strong> / {goalMin} 分钟
            {todayMin >= goalMin && <span className="ml-2 font-semibold text-[var(--accent)]">达标了</span>}
          </p>
          {data.vocabDue > 0 && (
            <button
              type="button"
              onClick={props.onGoReview}
              className="shrink-0 rounded-full bg-[var(--amber-bg)] px-3 py-1.5 text-sm font-semibold text-[var(--amber)]"
            >
              {data.vocabDue} 个生词待复习
            </button>
          )}
        </div>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--surface-alt)]">
          <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${goalPct}%` }} />
        </div>
        <div className="mt-3 flex items-end gap-2" aria-hidden="true">
          {data.weekSeconds.map((d) => {
            const mins = d.seconds / 60;
            const h = Math.max(3, Math.min(36, (mins / Math.max(goalMin, 1)) * 36));
            return (
              <div key={d.date} className="flex flex-1 flex-col items-center gap-1">
                <div
                  className="w-full max-w-8 rounded-t bg-[var(--accent)] opacity-70"
                  style={{ height: `${h}px` }}
                />
                <span className="text-[10px] text-[var(--dim)]">{d.date.slice(8)}日</span>
              </div>
            );
          })}
        </div>
      </section>

      {continueDoc && (
        <button
          type="button"
          onClick={() => props.onOpenDoc(continueDoc.id)}
          className="mt-4 flex w-full items-center gap-3 rounded-2xl bg-[var(--surface)] p-4 text-left"
        >
          <BookOpen className="shrink-0 text-[var(--accent)]" size={22} />
          <span className="min-w-0 flex-1">
            <span className="block text-xs text-[var(--dim)]">继续阅读</span>
            <span className="font-reading block truncate font-semibold">{continueDoc.title}</span>
          </span>
          <span className="text-sm text-[var(--dim)]">
            {Math.round(docProgress(continueDoc) * 100)}%
          </span>
          <ChevronRight size={18} className="text-[var(--dim)]" />
        </button>
      )}

      {data.status.error && (
        <p className="mt-4 rounded-xl bg-[var(--amber-bg)] px-4 py-3 text-sm text-[var(--amber)]">
          推荐更新没成功（{data.status.error}），下面是上次的推荐。
        </p>
      )}

      {hero ? (
        <>
          <RecoHero
            reco={hero}
            fetching={props.pendingRecoId === hero.id || hero.status === "fetching"}
            onOpen={() => (hero.documentId ? props.onOpenDoc(hero.documentId) : props.onOpenReco(hero.id))}
            onSave={() => setStatus.mutate({ id: hero.id, status: "saved" })}
            onDismiss={() => setStatus.mutate({ id: hero.id, status: "dismissed" })}
          />
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {rest.map((reco) => (
              <RecoCard
                key={reco.id}
                reco={reco}
                fetching={props.pendingRecoId === reco.id || reco.status === "fetching"}
                onOpen={() => (reco.documentId ? props.onOpenDoc(reco.documentId) : props.onOpenReco(reco.id))}
                onSave={() => setStatus.mutate({ id: reco.id, status: "saved" })}
                onDismiss={() => setStatus.mutate({ id: reco.id, status: "dismissed" })}
              />
            ))}
          </div>
        </>
      ) : (
        <section className="mt-6 rounded-2xl bg-[var(--surface)] p-6 text-center">
          <Sparkles className="mx-auto text-[var(--accent)]" size={28} />
          <p className="mt-3 font-semibold">
            {props.refreshing ? "正在按你的水平和兴趣挑文章…" : "今天的推荐还没生成"}
          </p>
          <p className="mx-auto mt-1 max-w-md text-sm text-[var(--dim)]">
            会从你关注的领域里挑几篇免费的英文长文，再加一篇跳出日常阅读圈的。也可以先导入你自己的文章或书。
          </p>
          <div className="mt-4 flex justify-center gap-3">
            <button
              type="button"
              onClick={props.onRefresh}
              disabled={props.refreshing}
              className="rounded-xl bg-[var(--accent)] px-4 py-2.5 font-semibold text-[var(--on-accent)]"
            >
              生成今日推荐
            </button>
            <button
              type="button"
              onClick={props.onImport}
              className="rounded-xl border border-[var(--border)] px-4 py-2.5 font-semibold"
            >
              导入我的文章
            </button>
          </div>
        </section>
      )}

      {saved.length > 0 && (
        <section className="mt-8">
          <h2 className="font-reading text-xl font-bold">收藏待读</h2>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            {saved.map((reco) => (
              <RecoCard
                key={reco.id}
                reco={reco}
                fetching={props.pendingRecoId === reco.id || reco.status === "fetching"}
                onOpen={() => (reco.documentId ? props.onOpenDoc(reco.documentId) : props.onOpenReco(reco.id))}
                onSave={() => setStatus.mutate({ id: reco.id, status: "active" })}
                onDismiss={() => setStatus.mutate({ id: reco.id, status: "dismissed" })}
                savedState
              />
            ))}
          </div>
        </section>
      )}

      <p className="mt-8 text-xs leading-5 text-[var(--dim)]">
        推荐按你的水平「{data.profile.level}」和兴趣（{data.profile.interests.join("、")}）挑选，每天自动更新；
        难度与时长为估计。文章来自原站，点「原文」可查看出处。
      </p>
    </div>
  );
}

function docProgress(doc: DocSummary): number {
  if (doc.finished) return 1;
  if (doc.sectionCount <= 1) return doc.progressFraction;
  return (doc.progressSection + doc.progressFraction) / doc.sectionCount;
}

function RecoMeta({ reco }: { reco: Reco }) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--dim)]">
      <span className="rounded-full bg-[var(--surface-alt)] px-2 py-0.5 font-medium text-[var(--accent)]">
        {reco.topic}
      </span>
      <span>{reco.source}</span>
      <span>· 约 {reco.readMinutes} 分钟</span>
      <DifficultyBadge rate={reco.unknownRate} tier={reco.difficultyTier} />
      {reco.unknownRate === null && reco.difficulty && <span>· {reco.difficulty}（估计）</span>}
    </p>
  );
}

function RecoActions(props: {
  reco: Reco;
  fetching: boolean;
  savedState?: boolean;
  onOpen: () => void;
  onSave: () => void;
  onDismiss: () => void;
}) {
  const { reco } = props;
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={props.onOpen}
        disabled={props.fetching}
        className="flex items-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-2.5 font-semibold text-[var(--on-accent)]"
      >
        {props.fetching ? <Loader2 size={16} className="animate-spin" /> : <BookOpen size={16} />}
        {props.fetching ? "抓取全文中…" : reco.documentId ? "继续阅读" : "开始阅读"}
      </button>
      <button
        type="button"
        aria-label={props.savedState ? "取消收藏" : "收藏待读"}
        onClick={props.onSave}
        className="flex items-center gap-1 rounded-xl border border-[var(--border)] px-3 py-2.5 text-sm"
      >
        {props.savedState ? <BookmarkCheck size={16} /> : <Bookmark size={16} />}
        {props.savedState ? "已收藏" : "收藏"}
      </button>
      <a
        href={reco.url}
        target="_blank"
        rel="noreferrer"
        aria-label="查看原文"
        className="flex items-center gap-1 rounded-xl border border-[var(--border)] px-3 py-2.5 text-sm"
      >
        <ExternalLink size={15} /> 原文
      </a>
      <button
        type="button"
        aria-label="不感兴趣"
        onClick={props.onDismiss}
        className="ml-auto px-2 py-2 text-sm text-[var(--dim)]"
      >
        不感兴趣
      </button>
    </div>
  );
}

function RecoHero(props: {
  reco: Reco;
  fetching: boolean;
  onOpen: () => void;
  onSave: () => void;
  onDismiss: () => void;
}) {
  const { reco } = props;
  return (
    <article className="mt-6 rounded-3xl bg-[var(--surface)] p-6 md:p-8">
      <RecoMeta reco={reco} />
      <h2 className="font-reading mt-3 text-3xl font-bold leading-tight md:text-4xl">{reco.title}</h2>
      {reco.introZh && <p className="mt-3 leading-7 text-[var(--dim)]">{reco.introZh}</p>}
      {reco.whyZh && (
        <p className="mt-3 border-l-[3px] border-[var(--accent)] pl-3 leading-7">
          <span className="font-semibold text-[var(--accent)]">为什么推给你：</span>
          {reco.whyZh}
        </p>
      )}
      {reco.status === "failed" && (
        <p className="mt-3 text-sm text-[var(--amber)]">这篇没抓到全文（可能有付费墙），点「原文」去原站读，或换一篇。</p>
      )}
      <RecoActions {...props} />
    </article>
  );
}

function RecoCard(props: {
  reco: Reco;
  fetching: boolean;
  savedState?: boolean;
  onOpen: () => void;
  onSave: () => void;
  onDismiss: () => void;
}) {
  const { reco } = props;
  return (
    <article className="flex flex-col rounded-2xl bg-[var(--surface)] p-5">
      <RecoMeta reco={reco} />
      <h3 className="font-reading mt-2 text-xl font-bold leading-snug">{reco.title}</h3>
      {reco.introZh && <p className="mt-2 line-clamp-3 text-sm leading-6 text-[var(--dim)]">{reco.introZh}</p>}
      {reco.whyZh && <p className="mt-2 text-sm leading-6">为什么推给你：{reco.whyZh}</p>}
      {reco.status === "failed" && (
        <p className="mt-2 text-sm text-[var(--amber)]">没抓到全文，可点原文去原站读。</p>
      )}
      <div className="mt-auto">
        <RecoActions {...props} />
      </div>
    </article>
  );
}

// ---------------------------------------------------------------------------
// Shelf
// ---------------------------------------------------------------------------

function ShelfView(props: {
  documents: DocSummary[];
  onOpenDoc: (id: number) => void;
  onImport: () => void;
}) {
  const queryClient = useQueryClient();
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const del = useMutation({
    mutationFn: (id: number) => api.deleteDocument({ id }),
    onSuccess: () => {
      setConfirmDelete(null);
      void queryClient.invalidateQueries({ queryKey: ["home"] });
    },
    onError: () => {},
  });

  return (
    <div>
      <div className="flex items-end justify-between gap-3">
        <h1 className="font-reading text-3xl font-bold">书架</h1>
        <button
          type="button"
          onClick={props.onImport}
          className="flex items-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-2.5 font-semibold text-[var(--on-accent)]"
        >
          <Plus size={16} /> 导入
        </button>
      </div>
      {props.documents.length === 0 ? (
        <section className="mt-6 rounded-2xl bg-[var(--surface)] p-6 text-center">
          <Library className="mx-auto text-[var(--accent)]" size={28} />
          <p className="mt-3 font-semibold">书架还是空的</p>
          <p className="mx-auto mt-1 max-w-md text-sm leading-6 text-[var(--dim)]">
            从今日推荐开始读第一篇，或导入你自己的英文书（{SUPPORTED_FORMATS}）、粘贴文章、贴一个网页链接。
          </p>
          <button
            type="button"
            onClick={props.onImport}
            className="mt-4 rounded-xl bg-[var(--accent)] px-4 py-2.5 font-semibold text-[var(--on-accent)]"
          >
            导入文章或书
          </button>
        </section>
      ) : (
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          {props.documents.map((doc) => (
            <article key={doc.id} className="rounded-2xl bg-[var(--surface)] p-5">
              <p className="text-xs text-[var(--dim)]">
                {doc.kind === "book" ? "书" : "文章"}
                {doc.sourceName ? ` · ${doc.sourceName}` : ""}
                {doc.author ? ` · ${doc.author}` : ""} · {doc.wordCount.toLocaleString()} 词
                {doc.sectionCount > 1 ? ` · ${doc.sectionCount} 章` : ""}
              </p>
              {doc.unknownRate !== null && (
                <p className="mt-1.5 flex text-xs">
                  <DifficultyBadge rate={doc.unknownRate} tier={doc.difficultyTier} />
                </p>
              )}
              <button
                type="button"
                onClick={() => props.onOpenDoc(doc.id)}
                className="font-reading mt-2 block text-left text-xl font-bold leading-snug"
              >
                {doc.title}
              </button>
              <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[var(--surface-alt)]">
                <div
                  className="h-full rounded-full bg-[var(--accent)]"
                  style={{ width: `${Math.round(docProgress(doc) * 100)}%` }}
                />
              </div>
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => props.onOpenDoc(doc.id)}
                  className="rounded-xl bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--on-accent)]"
                >
                  {doc.lastReadAt ? (doc.finished ? "重读" : "继续读") : "开始读"}
                </button>
                <span className="text-sm text-[var(--dim)]">{Math.round(docProgress(doc) * 100)}%</span>
                {doc.sourceUrl && (
                  <a
                    href={doc.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    aria-label="查看原文"
                    className="flex items-center gap-1 px-2 py-2 text-sm text-[var(--dim)]"
                  >
                    <ExternalLink size={14} /> 原文
                  </a>
                )}
                {confirmDelete === doc.id ? (
                  <span className="ml-auto flex items-center gap-2 text-sm">
                    <button
                      type="button"
                      onClick={() => del.mutate(doc.id)}
                      className="rounded-lg bg-red-600 px-3 py-2 font-semibold text-white"
                    >
                      确认删除
                    </button>
                    <button type="button" onClick={() => setConfirmDelete(null)} className="px-2 py-2">
                      取消
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    aria-label={`删除《${doc.title}》`}
                    onClick={() => setConfirmDelete(doc.id)}
                    className="ml-auto px-2 py-2 text-[var(--dim)]"
                  >
                    <Trash2 size={17} />
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Reader
// ---------------------------------------------------------------------------

function Reader(props: {
  docId: number;
  profile: Home["profile"];
  today: string;
  onBack: () => void;
}) {
  const queryClient = useQueryClient();
  const doc = useQuery({
    queryKey: ["document", props.docId],
    queryFn: () => api.getDocument({ id: props.docId }),
  });
  const [section, setSection] = useState<number | null>(null);
  const [mode, setMode] = useState<"word" | "sentence">("word");
  const [fontSize, setFontSize] = useState(props.profile.fontSize);
  const [wordCard, setWordCard] = useState<{ word: string; sentence: string } | null>(null);
  const [sentenceCard, setSentenceCard] = useState<string | null>(null);
  const [selectedPara, setSelectedPara] = useState<number | null>(null);
  const [inlineGloss, setInlineGloss] = useState(props.profile.inlineGloss);
  const [selection, setSelection] = useState<{ text: string; pIdx: number } | null>(null);
  const [selectionNote, setSelectionNote] = useState("");
  const [showHighlights, setShowHighlights] = useState(false);
  const [readerNotice, setReaderNotice] = useState("");
  const [paraTranslation, setParaTranslation] = useState<Record<number, string>>({});
  const scrollRef = useRef<HTMLDivElement>(null);
  const restoredRef = useRef(false);
  const secondsRef = useRef(0);

  const saveProgress = useMutation({
    mutationFn: (args: {
      section: number;
      fraction: number;
      finished: boolean;
      addSeconds: number;
    }) =>
      api.saveProgress({
        id: props.docId,
        section: args.section,
        fraction: args.fraction,
        finished: args.finished,
        today: props.today,
        addSeconds: args.addSeconds,
      }),
    onError: () => {},
  });
  const saveRef = useRef(saveProgress.mutate);
  saveRef.current = saveProgress.mutate;

  const data = doc.data;
  const currentSection = section ?? data?.document.progressSection ?? 0;
  const sections = data?.document.sections ?? [];
  const activeSection = sections[Math.min(currentSection, Math.max(0, sections.length - 1))];

  const savedMap = useMemo(() => {
    const map = new Map<string, { gloss: string; status: string }>();
    for (const w of data?.savedWords ?? []) {
      if (w.kind === "phrase") continue;
      for (const v of wordVariants(w.lemma))
        map.set(v, { gloss: w.meaningZh, status: w.status });
    }
    return map;
  }, [data?.savedWords]);

  const phraseList = useMemo(
    () =>
      (data?.savedWords ?? [])
        .filter((w) => w.kind === "phrase" && w.status !== "mastered")
        .map((w) => ({ lemma: w.lemma, gloss: w.meaningZh, status: w.status, words: w.lemma.split(/\s+/) }))
        .sort((a, b) => b.words.length - a.words.length),
    [data?.savedWords],
  );

  const glossToggle = useMutation({
    mutationFn: (enabled: boolean) => api.setInlineGloss({ enabled }),
    onError: () => {},
  });
  const addHighlight = useMutation({
    mutationFn: (args: { text: string; note: string }) =>
      api.addHighlight({
        documentId: props.docId,
        documentTitle: data?.document.title ?? "",
        sourceUrl: data?.document.sourceUrl ?? "",
        text: args.text,
        note: args.note,
        sectionIndex: currentSection,
      }),
    onSuccess: () => {
      setReaderNotice("已划线保存。点右上角「划线」可加笔记或导出到 Obsidian。");
      void queryClient.invalidateQueries({ queryKey: ["document", props.docId] });
      void queryClient.invalidateQueries({ queryKey: ["home"] });
    },
    onError: () => setReaderNotice("划线保存失败，再试一次。"),
  });

  const captureSelection = () => {
    window.setTimeout(() => {
      const sel = window.getSelection();
      const text = sel?.toString().replace(/\s+/g, " ").trim() ?? "";
      if (!sel || text.length < 2 || text.length > 600 || !/[a-zA-Z]/.test(text)) return;
      const node = sel.anchorNode;
      const el = node instanceof Element ? node : node?.parentElement;
      const paraEl = el?.closest("[data-pidx]");
      const pIdx = paraEl ? Number(paraEl.getAttribute("data-pidx")) : 0;
      setSelection({ text, pIdx });
      setSelectionNote("");
    }, 60);
  };

  // Restore scroll position once.
  useEffect(() => {
    if (!data || restoredRef.current) return;
    restoredRef.current = true;
    const el = scrollRef.current;
    if (el && data.document.progressFraction > 0) {
      requestAnimationFrame(() => {
        el.scrollTop = data.document.progressFraction * (el.scrollHeight - el.clientHeight);
      });
    }
  }, [data]);

  // Accumulate reading time; flush every 30s and on unmount.
  useEffect(() => {
    const timer = window.setInterval(() => {
      secondsRef.current += 30;
      const el = scrollRef.current;
      const fraction =
        el && el.scrollHeight > el.clientHeight
          ? el.scrollTop / (el.scrollHeight - el.clientHeight)
          : 0;
      saveRef.current({
        section: currentSectionRef.current,
        fraction,
        finished: false,
        addSeconds: 30,
      });
      secondsRef.current = 0;
    }, 30000);
    return () => window.clearInterval(timer);
  }, []);
  const currentSectionRef = useRef(0);
  currentSectionRef.current = currentSection;

  const persistPosition = (sec: number, finished = false) => {
    const el = scrollRef.current;
    const fraction =
      el && el.scrollHeight > el.clientHeight
        ? Math.min(1, Math.max(0, el.scrollTop / (el.scrollHeight - el.clientHeight)))
        : 0;
    saveProgress.mutate({ section: sec, fraction, finished, addSeconds: 0 });
  };

  const goSection = (next: number) => {
    const clamped = Math.min(Math.max(0, next), sections.length - 1);
    setSection(clamped);
    setSelectedPara(null);
    setParaTranslation({});
    requestAnimationFrame(() => scrollRef.current?.scrollTo({ top: 0 }));
    saveProgress.mutate({ section: clamped, fraction: 0, finished: false, addSeconds: 0 });
  };

  const translatePara = useMutation({
    mutationFn: (args: { index: number; paragraph: string }) =>
      api.translateParagraph({ paragraph: args.paragraph }),
    onSuccess: (res, args) =>
      setParaTranslation((prev) => ({ ...prev, [args.index]: res.translationZh })),
    onError: () => {},
  });

  if (doc.isPending) {
    return (
      <p className="flex items-center gap-2 px-6 py-16 text-[var(--dim)]">
        <Loader2 className="animate-spin" size={18} /> 正在打开…
      </p>
    );
  }
  if (doc.error || !data || !activeSection) {
    return (
      <div className="px-6 py-16">
        <p className="mb-4">这篇没能打开。</p>
        <button
          type="button"
          onClick={props.onBack}
          className="rounded-xl bg-[var(--accent)] px-4 py-2.5 font-semibold text-[var(--on-accent)]"
        >
          返回
        </button>
      </div>
    );
  }

  // Token renderer: saved phrases match as a unit, saved words carry an
  // inline gloss (行内小释义) when enabled, mastered words render plain.
  const renderTokens = (paragraph: string) => {
    const tokens = paragraph.split(/(\s+)/);
    const out: ReactNode[] = [];
    const glossNode = (
      key: number, display: string, gloss: string, status: string,
      onTap: () => void, label: string,
    ) => {
      const cls = status === "learning" ? "learning-word" : "saved-word";
      const inner = (
        <span
          role="button" tabIndex={0} aria-label={label} className={cls}
          title={gloss}
          onClick={onTap}
          onKeyDown={(e) => { if (e.key === "Enter") onTap(); }}
        >
          {display}
        </span>
      );
      return inlineGloss && shortGloss(gloss) ? (
        <ruby key={key} className="inline-gloss">
          {inner}
          <rt>{shortGloss(gloss)}</rt>
        </ruby>
      ) : (
        <span key={key}>{inner}</span>
      );
    };
    let i = 0;
    while (i < tokens.length) {
      const token = tokens[i] ?? "";
      if (/^\s+$/.test(token)) { out.push(<span key={i}> </span>); i++; continue; }
      // Phrase match across following word tokens.
      let matched = false;
      for (const phrase of phraseList) {
        const n = phrase.words.length;
        const wordIdx: number[] = [];
        let k = i;
        while (wordIdx.length < n && k < tokens.length) {
          if (!/^\s+$/.test(tokens[k] ?? "")) wordIdx.push(k);
          k++;
        }
        if (wordIdx.length < n) continue;
        const joined = wordIdx.map((idx) => normalizeToken(tokens[idx] ?? "")).join(" ");
        if (joined === phrase.lemma) {
          const end = (wordIdx[n - 1] ?? i) + 1;
          const display = tokens.slice(i, end).join("");
          out.push(glossNode(i, display, phrase.gloss, phrase.status,
            () => setWordCard({ word: phrase.lemma, sentence: sentenceOf(paragraph, phrase.words[0] ?? phrase.lemma) }),
            `查短语 ${phrase.lemma}`));
          i = end;
          matched = true;
          break;
        }
      }
      if (matched) continue;
      const norm = normalizeToken(token);
      if (!/^[a-z][a-z'-]*$/.test(norm)) { out.push(<span key={i}>{token}</span>); i++; continue; }
      const saved = savedMap.get(norm);
      if (saved && saved.status !== "mastered") {
        out.push(glossNode(i, token, saved.gloss, saved.status,
          () => setWordCard({ word: norm, sentence: sentenceOf(paragraph, norm) }),
          `查词 ${norm}`));
      } else {
        out.push(
          <span
            key={i} role="button" tabIndex={0} aria-label={`查词 ${norm}`}
            className="tap-word"
            onClick={() => setWordCard({ word: norm, sentence: sentenceOf(paragraph, norm) })}
            onKeyDown={(e) => {
              if (e.key === "Enter") setWordCard({ word: norm, sentence: sentenceOf(paragraph, norm) });
            }}
          >
            {token}
          </span>,
        );
      }
      i++;
    }
    return out;
  };

  const isLastSection = currentSection >= sections.length - 1;

  return (
    <div className="flex h-screen flex-col">
      <header className="z-10 border-b border-[var(--border)] bg-[var(--surface)] px-3 pb-2 pt-safe">
        <div className="mx-auto flex max-w-4xl items-center gap-1">
          <button
            type="button"
            aria-label="返回书架"
            onClick={() => {
              persistPosition(currentSection);
              props.onBack();
            }}
            className="flex items-center gap-1 rounded-lg px-2 py-2 font-medium text-[var(--accent)]"
          >
            <ChevronLeft size={20} /> 返回
          </button>
          <p className="font-reading min-w-0 flex-1 truncate text-center font-semibold">
            {data.document.title}
          </p>
          <button
            type="button"
            aria-label="减小字号"
            onClick={() => setFontSize((s) => Math.max(16, s - 1))}
            className="rounded-lg px-2 py-2 text-sm"
          >
            A-
          </button>
          <button
            type="button"
            aria-label="增大字号"
            onClick={() => setFontSize((s) => Math.min(28, s + 1))}
            className="rounded-lg px-2 py-2 text-base font-semibold"
          >
            A+
          </button>
        </div>
        <div className="mx-auto mt-1 flex max-w-4xl items-center justify-start gap-2 overflow-x-auto whitespace-nowrap sm:justify-center">
          <div className="flex shrink-0 rounded-full bg-[var(--surface-alt)] p-1 text-sm">
            <button
              type="button"
              aria-label="点词查义模式"
              onClick={() => setMode("word")}
              className={`rounded-full px-3 py-1.5 ${mode === "word" ? "bg-[var(--surface)] font-semibold text-[var(--accent)]" : ""}`}
            >
              点词查义
            </button>
            <button
              type="button"
              aria-label="拆长难句模式"
              onClick={() => setMode("sentence")}
              className={`rounded-full px-3 py-1.5 ${mode === "sentence" ? "bg-[var(--surface)] font-semibold text-[var(--accent)]" : ""}`}
            >
              拆长难句
            </button>
          </div>
          <button
            type="button"
            aria-label={inlineGloss ? "关闭行内小释义" : "打开行内小释义"}
            aria-pressed={inlineGloss}
            onClick={() => {
              const next = !inlineGloss;
              setInlineGloss(next);
              glossToggle.mutate(next);
            }}
            className={`flex items-center gap-1 rounded-full px-3 py-1.5 text-sm ${
              inlineGloss ? "bg-[var(--amber-bg)] font-semibold text-[var(--amber)]" : "bg-[var(--surface-alt)] text-[var(--dim)]"
            }`}
          >
            {inlineGloss ? <Eye size={15} /> : <EyeOff size={15} />} 行内释义
          </button>
          <button
            type="button"
            aria-label="查看划线笔记"
            onClick={() => setShowHighlights((v) => !v)}
            className="flex items-center gap-1 rounded-full bg-[var(--surface-alt)] px-3 py-1.5 text-sm text-[var(--dim)]"
          >
            <PenLine size={15} /> 划线{data.highlights.length ? `（${data.highlights.length}）` : ""}
          </button>
          <span className="hidden text-xs text-[var(--dim)] lg:block">
            {mode === "word"
              ? "点词看释义；划选短语可收藏，划选句子可划线"
              : "点任意句子看翻译与结构拆解"}
          </span>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <div
          ref={scrollRef}
          className="min-w-0 flex-1 overflow-y-auto"
          onScroll={() => {
            // Lightweight position save, throttled by the 30s timer as well.
          }}
        >
          <article
            className="mx-auto max-w-[42rem] px-5 pb-24 pt-6 md:px-8"
            onMouseUp={captureSelection}
            onTouchEnd={captureSelection}
          >
            {currentSection === 0 && (
              <>
                <h1 className="font-reading text-3xl font-bold leading-tight md:text-4xl">
                  {data.document.title}
                </h1>
                <p className="mt-3 text-sm text-[var(--dim)]">
                  {[data.document.author, data.document.sourceName].filter(Boolean).join(" · ")}
                  {data.document.sourceUrl && (
                    <>
                      {" · "}
                      <a
                        href={data.document.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[var(--accent)] underline"
                      >
                        原文出处
                      </a>
                    </>
                  )}
                </p>
              </>
            )}
            {currentSection === 0 && data.document.unknownRate !== null && (
              <p className="mt-2 flex text-xs">
                <DifficultyBadge rate={data.document.unknownRate} tier={data.document.difficultyTier} />
              </p>
            )}
            {readerNotice && (
              <p role="status" className="font-ui mt-3 flex items-center justify-between gap-3 rounded-xl bg-[var(--surface-alt)] px-4 py-2.5 text-sm">
                <span>{readerNotice}</span>
                <button type="button" aria-label="关闭提示" onClick={() => setReaderNotice("")}>
                  <X size={15} />
                </button>
              </p>
            )}
            {activeSection.heading && (
              <h2 className="font-reading mb-4 mt-8 text-2xl font-bold">{activeSection.heading}</h2>
            )}

            <div
              className="font-reading mt-6"
              style={{
                fontSize: `${fontSize}px`,
                lineHeight: props.profile.lineHeightPct / 100 + (inlineGloss ? 0.45 : 0),
              }}
            >
              {activeSection.paragraphs.map((paragraph, pIdx) =>
                paragraph.startsWith("[[imgurl:") ? (
                  <div key={pIdx} className="mb-5">
                    <img
                      src={paragraph.slice("[[imgurl:".length, -2)}
                      alt={activeSection.heading || `第 ${pIdx + 1} 页`}
                      className="mx-auto w-full max-w-[36rem] rounded-lg border border-[var(--border)]"
                      loading="lazy"
                    />
                  </div>
                ) : (
                <div key={pIdx} data-pidx={pIdx} className="mb-5">
                  <p>
                    {mode === "sentence"
                      ? splitSentences(paragraph).map((sentence, sIdx) => (
                          <span key={sIdx}>
                            <button
                              type="button"
                              aria-label={`拆解句子：${sentence.slice(0, 40)}`}
                              onClick={() => setSentenceCard(sentence)}
                              className="rounded px-0.5 text-left align-baseline hover:bg-[var(--surface-alt)]"
                              style={{ fontSize: "inherit", lineHeight: "inherit", minHeight: 0 }}
                            >
                              {sentence}
                            </button>{" "}
                          </span>
                        ))
                      : renderTokens(paragraph)}
                  </p>

                  <div className="font-ui mt-1 flex items-center gap-3 text-[13px]">
                    <button
                      type="button"
                      aria-label={`翻译第 ${pIdx + 1} 段`}
                      onClick={() =>
                        paraTranslation[pIdx]
                          ? setParaTranslation((prev) => {
                              const next = { ...prev };
                              delete next[pIdx];
                              return next;
                            })
                          : translatePara.mutate({ index: pIdx, paragraph })
                      }
                      className="py-1 text-[var(--dim)]"
                    >
                      {translatePara.isPending && translatePara.variables?.index === pIdx
                        ? "翻译中…"
                        : paraTranslation[pIdx]
                          ? "收起译文"
                          : "译本段"}
                    </button>
                    <button
                      type="button"
                      aria-label={`朗读第 ${pIdx + 1} 段`}
                      onClick={() => speak(paragraph)}
                      className="flex items-center gap-1 py-1 text-[var(--dim)]"
                    >
                      <Volume2 size={14} /> 朗读
                    </button>
                    <button
                      type="button"
                      aria-label={`拆解第 ${pIdx + 1} 段的句子`}
                      onClick={() => setSelectedPara(selectedPara === pIdx ? null : pIdx)}
                      className="py-1 text-[var(--dim)]"
                    >
                      拆句
                    </button>
                    <button
                      type="button"
                      aria-label={`划线保存第 ${pIdx + 1} 段`}
                      onClick={() => addHighlight.mutate({ text: paragraph, note: "" })}
                      className="flex items-center gap-1 py-1 text-[var(--dim)]"
                    >
                      <PenLine size={14} /> 划线本段
                    </button>
                  </div>
                  {selectedPara === pIdx && (
                    <div className="font-ui mt-1 flex flex-col gap-1 rounded-xl bg-[var(--surface-alt)] p-3 text-sm">
                      {splitSentences(paragraph).map((sentence, sIdx) => (
                        <button
                          key={sIdx}
                          type="button"
                          onClick={() => setSentenceCard(sentence)}
                          className="rounded-lg px-2 py-2 text-left leading-6 hover:bg-[var(--surface)]"
                        >
                          {sentence}
                        </button>
                      ))}
                    </div>
                  )}
                  {paraTranslation[pIdx] && (
                    <p className="font-ui mt-2 rounded-xl bg-[var(--surface)] p-3 text-[15px] leading-7 text-[var(--dim)]">
                      {paraTranslation[pIdx]}
                    </p>
                  )}
                </div>
                ),
              )}
            </div>

            {/* Section navigation */}
            <nav aria-label="章节导航" className="font-ui mt-10 flex items-center justify-between gap-3">
              <button
                type="button"
                disabled={currentSection === 0}
                onClick={() => goSection(currentSection - 1)}
                className="flex items-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 font-medium disabled:opacity-40"
              >
                <ChevronLeft size={16} /> 上一章
              </button>
              <span className="text-sm text-[var(--dim)]">
                {sections.length > 1 ? `第 ${currentSection + 1} / ${sections.length} 章` : "全文"}
              </span>
              {isLastSection ? (
                <button
                  type="button"
                  onClick={() => {
                    persistPosition(currentSection, true);
                    void queryClient.invalidateQueries({ queryKey: ["home"] });
                    props.onBack();
                  }}
                  className="rounded-xl bg-[var(--accent)] px-4 py-2.5 font-semibold text-[var(--on-accent)]"
                >
                  读完了
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => goSection(currentSection + 1)}
                  className="flex items-center gap-1 rounded-xl bg-[var(--accent)] px-4 py-2.5 font-semibold text-[var(--on-accent)]"
                >
                  下一章 <ChevronRight size={16} />
                </button>
              )}
            </nav>
            {sections.length > 1 && (
              <label className="font-ui mt-4 flex items-center gap-2 text-sm text-[var(--dim)]">
                跳到章节
                <select
                  aria-label="跳到章节"
                  value={currentSection}
                  onChange={(e) => goSection(Number(e.target.value))}
                  className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-2 text-[var(--text)]"
                >
                  {sections.map((s, i) => (
                    <option key={i} value={i}>
                      {i + 1}. {s.heading || `第 ${i + 1} 章`}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </article>
        </div>

        {/* Word / sentence panel: side panel on iPad, bottom sheet on phone */}
        {showHighlights && !wordCard && !sentenceCard && (
          <aside className="fixed inset-x-0 bottom-0 z-30 max-h-[72vh] overflow-y-auto rounded-t-3xl border-t border-[var(--border)] bg-[var(--surface)] p-5 pb-safe shadow-2xl md:static md:max-h-none md:w-96 md:shrink-0 md:rounded-none md:border-l md:border-t-0 md:shadow-none">
            <HighlightsPanel
              docId={props.docId}
              today={props.today}
              highlights={data.highlights}
              onClose={() => setShowHighlights(false)}
            />
          </aside>
        )}
        {(wordCard || sentenceCard) && (
          <aside className="fixed inset-x-0 bottom-0 z-30 max-h-[72vh] overflow-y-auto rounded-t-3xl border-t border-[var(--border)] bg-[var(--surface)] p-5 pb-safe shadow-2xl md:static md:max-h-none md:w-96 md:shrink-0 md:rounded-none md:border-l md:border-t-0 md:shadow-none">
            {wordCard && (
              <WordPanel
                key={`${wordCard.word}|${wordCard.sentence}`}
                word={wordCard.word}
                sentence={wordCard.sentence}
                docId={props.docId}
                docTitle={data.document.title}
                today={props.today}
                onClose={() => setWordCard(null)}
              />
            )}
            {sentenceCard && !wordCard && (
              <SentencePanel
                key={sentenceCard}
                sentence={sentenceCard}
                docId={props.docId}
                docTitle={data.document.title}
                today={props.today}
                onClose={() => setSentenceCard(null)}
                onLookupWord={(w) => setWordCard({ word: w, sentence: sentenceCard })}
              />
            )}
          </aside>
        )}
      </div>

      {selection && (
        <div className="fixed inset-x-3 bottom-3 z-40 mx-auto max-w-2xl rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 pb-safe shadow-2xl">
          <p className="font-reading line-clamp-2 text-sm leading-6">“{selection.text}”</p>
          <input
            aria-label="划线笔记（可选）"
            value={selectionNote}
            onChange={(e) => setSelectionNote(e.target.value)}
            placeholder="给这条划线加个笔记（可选）"
            className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm outline-none"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                addHighlight.mutate({ text: selection.text, note: selectionNote.trim() });
                setSelection(null);
                window.getSelection()?.removeAllRanges();
              }}
              className="flex items-center gap-1 rounded-xl bg-[var(--accent)] px-4 py-2.5 font-semibold text-[var(--on-accent)]"
            >
              <PenLine size={16} /> 划线保存
            </button>
            {selection.text.split(/\s+/).length <= 6 ? (
              <button
                type="button"
                onClick={() => {
                  const phrase = selection.text.replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, "").toLowerCase();
                  const para = activeSection.paragraphs[selection.pIdx] ?? selection.text;
                  setWordCard({ word: phrase, sentence: sentenceOf(para, phrase.split(" ")[0] ?? phrase) });
                  setSelection(null);
                }}
                className="flex items-center gap-1 rounded-xl border border-[var(--border)] px-4 py-2.5 font-medium"
              >
                <Bookmark size={16} /> 查义并收藏短语
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setSentenceCard(selection.text);
                  setSelection(null);
                }}
                className="rounded-xl border border-[var(--border)] px-4 py-2.5 font-medium"
              >
                拆解这句
              </button>
            )}
            <button
              type="button"
              aria-label="取消划选"
              onClick={() => {
                setSelection(null);
                window.getSelection()?.removeAllRanges();
              }}
              className="ml-auto rounded-xl px-3 py-2.5 text-[var(--dim)]"
            >
              <X size={18} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function HighlightsPanel(props: {
  docId: number;
  today: string;
  highlights: { id: number; text: string; note: string; sectionIndex: number; createdAt: string }[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [exportNote, setExportNote] = useState("");
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["document", props.docId] });
    void queryClient.invalidateQueries({ queryKey: ["home"] });
  };
  const saveNote = useMutation({
    mutationFn: (args: { id: number; note: string }) => api.updateHighlightNote(args),
    onSuccess: refresh,
    onError: () => {},
  });
  const del = useMutation({
    mutationFn: (id: number) => api.deleteHighlight({ id }),
    onSuccess: refresh,
    onError: () => {},
  });
  const exportMd = useMutation({
    mutationFn: () => api.exportObsidian({ today: props.today }),
    onSuccess: (res) => {
      downloadText(`Lexlume划线笔记-${props.today}.md`, res.markdown, "text/markdown;charset=utf-8");
      setExportNote(`已导出全部 ${res.count} 条划线，放进 Obsidian 仓库即可。`);
    },
    onError: () => setExportNote("导出失败，再试一次。"),
  });

  return (
    <div>
      <div className="flex items-start justify-between gap-3">
        <p className="font-semibold text-[var(--accent)]">本书划线（{props.highlights.length}）</p>
        <button type="button" aria-label="关闭划线面板" onClick={props.onClose} className="rounded-lg p-2">
          <X size={20} />
        </button>
      </div>
      <button
        type="button"
        onClick={() => exportMd.mutate()}
        className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-3 font-semibold text-[var(--on-accent)]"
      >
        <Download size={17} /> 导出全部划线到 Obsidian（.md）
      </button>
      {exportNote && <p role="status" className="mt-2 text-sm text-[var(--dim)]">{exportNote}</p>}
      {props.highlights.length === 0 && (
        <p className="mt-4 text-sm leading-6 text-[var(--dim)]">
          还没有划线。读的时候划选一句话点「划线保存」，或点段落旁的「划线本段」；笔记和出处会一起导出成 Obsidian Markdown。
        </p>
      )}
      <div className="mt-4 flex flex-col gap-4">
        {props.highlights.map((h) => (
          <article key={h.id} className="border-l-[3px] border-[var(--amber)] pl-3">
            <p className="font-reading leading-6">{h.text}</p>
            <p className="mt-1 text-xs text-[var(--dim)]">
              第 {h.sectionIndex + 1} 章 · {h.createdAt.slice(0, 10)}
            </p>
            <textarea
              aria-label="划线笔记"
              value={notes[h.id] ?? h.note}
              onChange={(e) => setNotes((prev) => ({ ...prev, [h.id]: e.target.value }))}
              placeholder="写点笔记…"
              rows={2}
              className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm outline-none"
            />
            <div className="mt-1 flex gap-2">
              <button
                type="button"
                onClick={() => saveNote.mutate({ id: h.id, note: notes[h.id] ?? h.note })}
                className="rounded-lg bg-[var(--surface-alt)] px-3 py-1.5 text-sm font-medium"
              >
                保存笔记
              </button>
              <button
                type="button"
                aria-label="删除这条划线"
                onClick={() => del.mutate(h.id)}
                className="flex items-center gap-1 rounded-lg px-3 py-1.5 text-sm text-red-600"
              >
                <Trash2 size={14} /> 删除
              </button>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}

function WordPanel(props: {
  word: string;
  sentence: string;
  docId: number;
  docTitle: string;
  today: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const lookup = useQuery({
    queryKey: ["word", props.word, props.sentence],
    queryFn: () => api.lookupWord({ word: props.word, sentence: props.sentence }),
  });
  const [saved, setSaved] = useState(false);
  const save = useMutation({
    mutationFn: (data: WordLookup) =>
      api.saveVocab({
        word: data.word,
        lemma: data.lemma,
        phonetic: data.phonetic,
        pos: data.pos,
        meaningZh: data.meaningZh,
        explanationEn: data.explanationEn,
        exampleEn: data.exampleEn,
        exampleZh: data.exampleZh,
        contextSentence: props.sentence,
        sourceTitle: props.docTitle,
        documentId: props.docId,
        today: props.today,
      }),
    onSuccess: () => {
      setSaved(true);
      void queryClient.invalidateQueries({ queryKey: ["home"] });
      void queryClient.invalidateQueries({ queryKey: ["document", props.docId] });
      void queryClient.invalidateQueries({ queryKey: ["vocab"] });
    },
    onError: () => {},
  });

  const data = lookup.data;
  const isSaved = saved || data?.alreadySaved;

  return (
    <div>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-reading text-3xl font-bold">{data?.lemma ?? props.word}</p>
          {props.word.includes(" ") && (
            <span className="mt-1 inline-block rounded-full bg-[var(--amber-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--amber)]">
              短语 / 搭配
            </span>
          )}
          <p className="mt-1 text-sm text-[var(--dim)]">
            {data?.phonetic} {data?.pos}
          </p>
        </div>
        <div className="flex gap-1">
          <button
            type="button"
            aria-label="朗读这个词"
            onClick={() => speak(data?.lemma ?? props.word)}
            className="rounded-lg p-2 text-[var(--accent)]"
          >
            <Volume2 size={20} />
          </button>
          <button type="button" aria-label="关闭词卡" onClick={props.onClose} className="rounded-lg p-2">
            <X size={20} />
          </button>
        </div>
      </div>

      {lookup.isPending && (
        <p className="mt-4 flex items-center gap-2 text-sm text-[var(--dim)]">
          <Loader2 className="animate-spin" size={16} /> 结合这句话的意思解释中…
        </p>
      )}
      {lookup.error && <p className="mt-4 text-sm">查词失败，检查网络后再点一次。</p>}
      {data && (
        <>
          <p className="mt-4 text-lg font-semibold leading-7">{data.meaningZh}</p>
          {data.explanationEn && (
            <p className="font-reading mt-2 leading-7 text-[var(--dim)]">{data.explanationEn}</p>
          )}
          <div className="mt-4 rounded-xl bg-[var(--surface-alt)] p-3">
            <p className="text-xs font-semibold text-[var(--dim)]">例句</p>
            <p className="font-reading mt-1 leading-6">{data.exampleEn}</p>
            <p className="mt-1 text-sm leading-6 text-[var(--dim)]">{data.exampleZh}</p>
          </div>
          {data.collocation && <p className="mt-3 text-sm leading-6">搭配：{data.collocation}</p>}
          {props.sentence && (
            <div className="mt-3">
              <p className="text-xs font-semibold text-[var(--dim)]">原句</p>
              <p className="font-reading mt-1 text-sm leading-6 text-[var(--dim)]">{props.sentence}</p>
            </div>
          )}
          <button
            type="button"
            disabled={isSaved || save.isPending}
            onClick={() => save.mutate(data)}
            className={`mt-5 flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 font-semibold ${
              isSaved
                ? "bg-[var(--amber-bg)] text-[var(--amber)]"
                : "bg-[var(--accent)] text-[var(--on-accent)]"
            }`}
          >
            {isSaved ? <BookmarkCheck size={18} /> : <Bookmark size={18} />}
            {isSaved
              ? "已在生词本（文中会高亮提醒）"
              : props.word.includes(" ")
                ? "收藏这个短语到生词本"
                : "加入生词本"}
          </button>
        </>
      )}
    </div>
  );
}

function SentencePanel(props: {
  sentence: string;
  docId: number;
  docTitle: string;
  today: string;
  onClose: () => void;
  onLookupWord: (word: string) => void;
}) {
  const help = useQuery({
    queryKey: ["sentence", props.sentence],
    queryFn: () => api.explainSentence({ sentence: props.sentence }),
  });
  const data: SentenceHelp | undefined = help.data;
  return (
    <div>
      <div className="flex items-start justify-between gap-3">
        <p className="font-semibold text-[var(--accent)]">长难句拆解</p>
        <div className="flex gap-1">
          <button
            type="button"
            aria-label="朗读这句话"
            onClick={() => speak(props.sentence)}
            className="rounded-lg p-2 text-[var(--accent)]"
          >
            <Volume2 size={20} />
          </button>
          <button type="button" aria-label="关闭拆解" onClick={props.onClose} className="rounded-lg p-2">
            <X size={20} />
          </button>
        </div>
      </div>
      <p className="font-reading mt-2 leading-7">{props.sentence}</p>
      {help.isPending && (
        <p className="mt-4 flex items-center gap-2 text-sm text-[var(--dim)]">
          <Loader2 className="animate-spin" size={16} /> 拆解中…
        </p>
      )}
      {help.error && <p className="mt-4 text-sm">拆解失败，检查网络后再试。</p>}
      {data && (
        <>
          <div className="mt-4">
            <p className="text-xs font-semibold text-[var(--dim)]">中文翻译</p>
            <p className="mt-1 leading-7">{data.translationZh}</p>
          </div>
          <div className="mt-4 rounded-xl bg-[var(--surface-alt)] p-3">
            <p className="text-xs font-semibold text-[var(--dim)]">简单英文重述</p>
            <p className="font-reading mt-1 leading-7">{data.simplifiedEn}</p>
          </div>
          <div className="mt-4">
            <p className="text-xs font-semibold text-[var(--dim)]">结构拆解</p>
            <p className="mt-1 whitespace-pre-line leading-7">{data.structureZh}</p>
          </div>
          {data.keyWords.length > 0 && (
            <div className="mt-4">
              <p className="text-xs font-semibold text-[var(--dim)]">句中生词（点开可存入生词本）</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {data.keyWords.map((kw) => (
                  <button
                    key={kw.word}
                    type="button"
                    onClick={() => props.onLookupWord(kw.word.toLowerCase())}
                    className="rounded-full bg-[var(--amber-bg)] px-3 py-1.5 text-sm font-medium text-[var(--amber)]"
                  >
                    {kw.word} · {kw.meaningZh}
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Vocabulary book
// ---------------------------------------------------------------------------

function masteryLabel(word: VocabWord): string {
  return statusLabel(word.status);
}

function VocabView(props: {
  today: string;
  onGoReview: () => void;
  onOpenDoc: (id: number) => void;
}) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<number | null>(null);
  const vocab = useQuery({
    queryKey: ["vocab", props.today, search],
    queryFn: () => api.listVocab({ today: props.today, dueOnly: false, search }),
  });
  const del = useMutation({
    mutationFn: (id: number) => api.deleteVocab({ id }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["vocab"] });
      void queryClient.invalidateQueries({ queryKey: ["home"] });
    },
    onError: () => {},
  });
  const setStatus = useMutation({
    mutationFn: (args: { id: number; status: "new" | "learning" | "mastered" }) =>
      api.setVocabStatus({ ...args, today: props.today }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["vocab"] });
      void queryClient.invalidateQueries({ queryKey: ["home"] });
      void queryClient.invalidateQueries({ queryKey: ["vocab-due"] });
      void queryClient.invalidateQueries({ queryKey: ["vocab-radio"] });
    },
    onError: () => {},
  });
  const exportObsidian = useMutation({
    mutationFn: () => api.exportObsidian({ today: props.today }),
    onSuccess: (res) =>
      downloadText(`Lexlume划线笔记-${props.today}.md`, res.markdown, "text/markdown;charset=utf-8"),
    onError: () => {},
  });
  const exportWords = useMutation({
    mutationFn: () => api.exportVocab({}),
    onSuccess: (res) => {
      const blob = new Blob([res.tsv], { type: "text/tab-separated-values;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "生词本-anki.tsv";
      a.click();
      URL.revokeObjectURL(url);
    },
    onError: () => {},
  });

  const words = vocab.data?.words ?? [];
  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-reading text-3xl font-bold">生词本</h1>
          <p className="mt-1 text-sm text-[var(--dim)]">
            共 {vocab.data?.total ?? 0} 个 · 今天待复习 {vocab.data?.dueCount ?? 0} 个
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => exportObsidian.mutate()}
            className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 font-medium"
          >
            <PenLine size={16} /> 划线导出 Obsidian
          </button>
          <button
            type="button"
            onClick={() => exportWords.mutate()}
            disabled={!vocab.data?.total}
            className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 font-medium disabled:opacity-40"
          >
            <Download size={16} /> 导出 Anki
          </button>
          <button
            type="button"
            onClick={props.onGoReview}
            disabled={!vocab.data?.dueCount}
            className="rounded-xl bg-[var(--accent)] px-4 py-2.5 font-semibold text-[var(--on-accent)] disabled:opacity-40"
          >
            开始复习
          </button>
        </div>
      </div>

      <label className="mt-5 flex items-center gap-2 rounded-xl bg-[var(--surface)] px-4 py-1">
        <Search size={18} className="shrink-0 text-[var(--dim)]" />
        <input
          aria-label="搜索生词"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="搜单词或中文意思"
          className="min-w-0 flex-1 bg-transparent py-2.5 outline-none"
        />
      </label>

      <WordRadio today={props.today} />

      {vocab.isPending && <p className="py-10 text-[var(--dim)]">加载中…</p>}
      {vocab.data && words.length === 0 && (
        <section className="mt-6 rounded-2xl bg-[var(--surface)] p-6 text-center">
          <BookMarked className="mx-auto text-[var(--accent)]" size={28} />
          <p className="mt-3 font-semibold">{search ? "没搜到这个词" : "生词本还是空的"}</p>
          <p className="mx-auto mt-1 max-w-md text-sm leading-6 text-[var(--dim)]">
            读文章时点任意单词，点「加入生词本」，它就会带着原句和例句存到这里；之后在任何文章里再遇到都会高亮提醒。
          </p>
        </section>
      )}

      <div className="mt-4 flex flex-col gap-3">
        {words.map((word) => (
          <article key={word.id} className="rounded-2xl bg-[var(--surface)] p-4">
            <div className="flex items-start gap-3">
              <button
                type="button"
                onClick={() => setExpanded(expanded === word.id ? null : word.id)}
                className="min-w-0 flex-1 text-left"
                aria-label={`查看 ${word.lemma} 详情`}
              >
                <span className="font-reading text-xl font-bold">{word.lemma}</span>
                {word.kind === "phrase" && (
                  <span className="ml-2 rounded-full bg-[var(--amber-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--amber)]">
                    短语
                  </span>
                )}
                <span className="ml-2 text-sm text-[var(--dim)]">
                  {word.phonetic} {word.pos}
                </span>
                <span className="mt-0.5 block leading-6">{word.meaningZh}</span>
              </button>
              <span className="shrink-0 rounded-full bg-[var(--surface-alt)] px-2.5 py-1 text-xs font-medium text-[var(--accent)]">
                {masteryLabel(word)}
              </span>
              <button
                type="button"
                aria-label={`朗读 ${word.lemma}`}
                onClick={() => speak(word.lemma)}
                className="shrink-0 rounded-lg p-2 text-[var(--accent)]"
              >
                <Volume2 size={18} />
              </button>
            </div>
            <p className="mt-1 text-xs text-[var(--dim)]">
              下次复习 {word.dueDate} · 已复习 {word.reps} 次
              {word.sourceTitle ? ` · 出自《${word.sourceTitle}》` : ""}
            </p>
            {expanded === word.id && (
              <div className="mt-3 border-t border-[var(--border)] pt-3">
                {word.explanationEn && (
                  <p className="font-reading leading-6 text-[var(--dim)]">{word.explanationEn}</p>
                )}
                <p className="mt-2 text-xs font-semibold text-[var(--dim)]">例句</p>
                <p className="font-reading mt-0.5 leading-6">{word.exampleEn}</p>
                <p className="text-sm leading-6 text-[var(--dim)]">{word.exampleZh}</p>
                {word.contextSentence && (
                  <>
                    <p className="mt-3 text-xs font-semibold text-[var(--dim)]">遇见它的原句</p>
                    <p className="font-reading mt-0.5 text-sm leading-6 text-[var(--dim)]">
                      {word.contextSentence}
                    </p>
                  </>
                )}
                <div className="mt-4">
                  <p className="text-xs font-semibold text-[var(--dim)]">
                    掌握程度（熟词不再高亮，也退出复习队列）
                  </p>
                  <div className="mt-2 grid grid-cols-3 gap-2" role="group" aria-label={`${word.lemma} 掌握程度`}>
                    {(
                      [
                        ["new", "生 · 还不认识"],
                        ["learning", "学 · 正在记"],
                        ["mastered", "熟 · 已掌握"],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        aria-label={`标记为${label}`}
                        aria-pressed={word.status === value}
                        onClick={() => setStatus.mutate({ id: word.id, status: value })}
                        className={`rounded-xl px-2 py-2.5 text-sm font-medium ${
                          word.status === value
                            ? "bg-[var(--accent)] font-semibold text-[var(--on-accent)]"
                            : "bg-[var(--surface-alt)] text-[var(--dim)]"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="mt-3 flex gap-2">
                  {word.documentId && (
                    <button
                      type="button"
                      onClick={() => props.onOpenDoc(word.documentId as number)}
                      className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-medium"
                    >
                      回原文看
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => del.mutate(word.id)}
                    className="flex items-center gap-1 rounded-lg px-3 py-2 text-sm text-red-600"
                  >
                    <Trash2 size={15} /> 移出生词本
                  </button>
                </div>
              </div>
            )}
          </article>
        ))}
      </div>
    </div>
  );
}


// ---------------------------------------------------------------------------
// 生词电台: word -> Chinese meaning -> example/context sentence, continuous.
// ---------------------------------------------------------------------------

function WordRadio({ today }: { today: string }) {
  const vocab = useQuery({
    queryKey: ["vocab-radio", today],
    queryFn: () => api.listVocab({ today, dueOnly: false, search: "" }),
  });
  const [scope, setScope] = useState<"due" | "all">("due");
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [paused, setPaused] = useState(false);
  const chainRef = useRef(0);

  const queue = useMemo(() => {
    const words = (vocab.data?.words ?? []).filter((w) => w.status !== "mastered");
    return scope === "due" ? words.filter((w) => w.dueDate <= today) : words;
  }, [vocab.data, scope, today]);
  const current = queue[Math.min(index, Math.max(0, queue.length - 1))];

  const stop = () => {
    chainRef.current++;
    try { window.speechSynthesis.cancel(); } catch { /* unsupported */ }
    setPlaying(false);
    setPaused(false);
  };
  useEffect(() => stop, []);

  const playFrom = (start: number) => {
    if (queue.length === 0) return;
    const chain = ++chainRef.current;
    try { window.speechSynthesis.cancel(); } catch { /* unsupported */ }
    setPlaying(true);
    setPaused(false);
    const speakItem = (i: number) => {
      if (chainRef.current !== chain) return;
      const word = queue[i];
      if (!word) { setPlaying(false); return; }
      setIndex(i);
      const parts: { text: string; lang: string; rate: number }[] = [
        { text: word.lemma, lang: "en-US", rate: 0.85 },
        { text: word.meaningZh, lang: "zh-CN", rate: 0.95 },
      ];
      const sentence = word.exampleEn || word.contextSentence;
      if (sentence) parts.push({ text: sentence, lang: "en-US", rate: 0.92 });
      if (word.exampleZh) parts.push({ text: word.exampleZh, lang: "zh-CN", rate: 0.95 });
      let part = 0;
      const nextPart = () => {
        if (chainRef.current !== chain) return;
        const item = parts[part++];
        if (!item) { speakItem(i + 1); return; }
        const u = new SpeechSynthesisUtterance(item.text);
        u.lang = item.lang;
        u.rate = item.rate;
        u.onend = nextPart;
        u.onerror = nextPart;
        window.speechSynthesis.speak(u);
      };
      nextPart();
    };
    speakItem(start);
  };

  return (
    <section aria-label="生词电台" className="mt-4 rounded-2xl bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-center gap-3">
        <Radio className="text-[var(--accent)]" size={22} />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">生词电台</p>
          <p className="text-xs text-[var(--dim)]">连播：单词 → 中文义 → 例句与译文，散步通勤磨耳朵</p>
        </div>
        <div className="flex rounded-full bg-[var(--surface-alt)] p-1 text-sm">
          {([["due", "待复习"], ["all", "全部生词"]] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-label={`电台范围 ${label}`}
              aria-pressed={scope === value}
              onClick={() => { stop(); setScope(value); setIndex(0); }}
              className={`rounded-full px-3 py-1.5 ${scope === value ? "bg-[var(--surface)] font-semibold text-[var(--accent)]" : ""}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {queue.length === 0 ? (
        <p className="mt-3 text-sm text-[var(--dim)]">
          {scope === "due" ? "今天没有待复习的词，切到「全部生词」也能听。" : "生词本还是空的，读文章时存几个词再来听。"}
        </p>
      ) : (
        <>
          <p className="mt-3 text-center">
            <span className="font-reading text-2xl font-bold">{current?.lemma}</span>
            <span className="ml-2 text-sm text-[var(--dim)]">{current?.meaningZh}</span>
          </p>
          <p className="mt-1 text-center text-xs text-[var(--dim)]">
            第 {Math.min(index + 1, queue.length)} / {queue.length} 个
          </p>
          <div className="mt-3 flex items-center justify-center gap-2">
            <button
              type="button" aria-label="上一个词"
              onClick={() => playFrom(Math.max(0, index - 1))}
              className="rounded-full bg-[var(--surface-alt)] p-3"
            >
              <SkipBack size={19} />
            </button>
            {playing && !paused ? (
              <button
                type="button" aria-label="暂停电台"
                onClick={() => { try { window.speechSynthesis.pause(); } catch { /* noop */ } setPaused(true); }}
                className="rounded-full bg-[var(--accent)] p-4 text-[var(--on-accent)]"
              >
                <Pause size={22} />
              </button>
            ) : (
              <button
                type="button" aria-label={paused ? "继续播放" : "播放生词电台"}
                onClick={() => {
                  if (paused) {
                    try { window.speechSynthesis.resume(); } catch { /* noop */ }
                    setPaused(false);
                  } else playFrom(index);
                }}
                className="rounded-full bg-[var(--accent)] p-4 text-[var(--on-accent)]"
              >
                <Play size={22} />
              </button>
            )}
            <button
              type="button" aria-label="下一个词"
              onClick={() => playFrom(Math.min(queue.length - 1, index + 1))}
              className="rounded-full bg-[var(--surface-alt)] p-3"
            >
              <SkipForward size={19} />
            </button>
            <button
              type="button" aria-label="停止电台" onClick={stop}
              className="rounded-full bg-[var(--surface-alt)] p-3 text-[var(--dim)]"
            >
              <Square size={17} />
            </button>
          </div>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Review (spaced repetition flashcards)
// ---------------------------------------------------------------------------

function ReviewView({ today }: { today: string }) {
  const queryClient = useQueryClient();
  const vocab = useQuery({
    queryKey: ["vocab-due", today],
    queryFn: () => api.listVocab({ today, dueOnly: true, search: "" }),
  });
  const [queue, setQueue] = useState<VocabWord[] | null>(null);
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [doneCount, setDoneCount] = useState(0);

  useEffect(() => {
    if (queue === null && vocab.data) setQueue(vocab.data.words);
  }, [vocab.data, queue]);

  const grade = useMutation({
    mutationFn: (args: { id: number; grade: "forgot" | "fuzzy" | "remembered" }) =>
      api.reviewVocab({ id: args.id, grade: args.grade, today }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["home"] });
      void queryClient.invalidateQueries({ queryKey: ["vocab"] });
    },
    onError: () => {},
  });

  const current = queue?.[index];
  const total = queue?.length ?? 0;

  const answer = (g: "forgot" | "fuzzy" | "remembered") => {
    if (!current) return;
    grade.mutate({ id: current.id, grade: g });
    setDoneCount((n) => n + 1);
    setRevealed(false);
    setIndex((i) => i + 1);
  };

  return (
    <div>
      <h1 className="font-reading text-3xl font-bold">复习</h1>
      <p className="mt-1 text-sm text-[var(--dim)]">
        按遗忘曲线安排：记得越牢，下次间隔越长。先想意思，再翻卡核对。
      </p>

      {vocab.isPending && <p className="py-10 text-[var(--dim)]">加载中…</p>}

      {queue !== null && total === 0 && (
        <section className="mt-6 rounded-2xl bg-[var(--surface)] p-6 text-center">
          <GraduationCap className="mx-auto text-[var(--accent)]" size={30} />
          <p className="mt-3 font-semibold">今天没有要复习的词</p>
          <p className="mx-auto mt-1 max-w-md text-sm leading-6 text-[var(--dim)]">
            去读一篇新文章，遇到生词点一下存进生词本，明天就会出现在这里。
          </p>
        </section>
      )}

      {queue !== null && total > 0 && !current && (
        <section className="mt-6 rounded-2xl bg-[var(--surface)] p-6 text-center">
          <GraduationCap className="mx-auto text-[var(--accent)]" size={30} />
          <p className="mt-3 text-lg font-semibold">这一轮复习完了，共 {doneCount} 个</p>
          <p className="mt-1 text-sm text-[var(--dim)]">下次到期时它们会再出现。去读点新的吧。</p>
        </section>
      )}

      {current && (
        <div className="mx-auto mt-6 max-w-xl">
          <p className="text-center text-sm text-[var(--dim)]">
            {index + 1} / {total}
          </p>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--surface-alt)]">
            <div
              className="h-full rounded-full bg-[var(--accent)]"
              style={{ width: `${Math.round((index / total) * 100)}%` }}
            />
          </div>
          <article className="mt-4 rounded-3xl bg-[var(--surface)] p-6 text-center md:p-8">
            <p className="font-reading text-4xl font-bold">{current.lemma}</p>
            <p className="mt-2 text-sm text-[var(--dim)]">
              {current.phonetic} {current.pos}
            </p>
            <button
              type="button"
              aria-label="朗读这个词"
              onClick={() => speak(current.lemma)}
              className="mt-2 rounded-full bg-[var(--surface-alt)] p-2.5 text-[var(--accent)]"
            >
              <Volume2 size={20} />
            </button>
            {current.contextSentence && (
              <p className="font-reading mx-auto mt-4 max-w-md leading-7 text-[var(--dim)]">
                “{current.contextSentence}”
              </p>
            )}
            {!revealed ? (
              <button
                type="button"
                onClick={() => setRevealed(true)}
                className="mt-6 w-full rounded-xl bg-[var(--accent)] px-4 py-3.5 font-semibold text-[var(--on-accent)]"
              >
                想好了，翻卡看意思
              </button>
            ) : (
              <>
                <div className="mt-5 border-t border-[var(--border)] pt-4 text-left">
                  <p className="text-lg font-semibold leading-7">{current.meaningZh}</p>
                  {current.explanationEn && (
                    <p className="font-reading mt-1 leading-6 text-[var(--dim)]">{current.explanationEn}</p>
                  )}
                  <p className="font-reading mt-3 leading-6">{current.exampleEn}</p>
                  <p className="text-sm leading-6 text-[var(--dim)]">{current.exampleZh}</p>
                </div>
                <div className="mt-5 grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => answer("forgot")}
                    className="rounded-xl bg-red-50 px-2 py-3 font-semibold text-red-700"
                  >
                    忘了
                    <span className="block text-xs font-normal">明天再来</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => answer("fuzzy")}
                    className="rounded-xl bg-[var(--amber-bg)] px-2 py-3 font-semibold text-[var(--amber)]"
                  >
                    模糊
                    <span className="block text-xs font-normal">间隔基本不变</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => answer("remembered")}
                    className="rounded-xl bg-[var(--accent)] px-2 py-3 font-semibold text-[var(--on-accent)]"
                  >
                    记得
                    <span className="block text-xs font-normal">拉长间隔</span>
                  </button>
                </div>
              </>
            )}
          </article>
        </div>
      )}

      <ReviewPassage today={today} />
    </div>
  );
}


// 本周生词复习短文 + 挖空自测
function ReviewPassage({ today }: { today: string }) {
  type Passage = ApiResponse<typeof api, "generateReviewPassage">;
  const [result, setResult] = useState<Passage | null>(null);
  const [inputs, setInputs] = useState<Record<number, string>>({});
  const [checked, setChecked] = useState(false);
  const [showFull, setShowFull] = useState(false);
  const generate = useMutation({
    mutationFn: () => api.generateReviewPassage({ today }),
    onSuccess: (res) => {
      setResult(res);
      setInputs({});
      setChecked(false);
      setShowFull(false);
    },
    onError: () => {},
  });

  const blanks = result?.answers ?? [];
  const isCorrect = (n: number) => {
    const answer = blanks[n - 1]?.word ?? "";
    const given = (inputs[n] ?? "").trim().toLowerCase().replace(/[^a-z' -]/g, "");
    return given.length > 0 && given === answer.toLowerCase();
  };
  const score = blanks.filter((_, i) => isCorrect(i + 1)).length;
  const clozeParts = (result?.cloze ?? "").split(/____\((\d+)\)/g);

  return (
    <section aria-label="生词复习短文" className="mx-auto mt-8 max-w-xl rounded-3xl bg-[var(--surface)] p-5 md:p-6">
      <div className="flex items-start gap-3">
        <Sparkles className="mt-0.5 shrink-0 text-[var(--accent)]" size={22} />
        <div className="min-w-0 flex-1">
          <h2 className="font-reading text-xl font-bold">本周生词复习短文</h2>
          <p className="mt-1 text-sm leading-6 text-[var(--dim)]">
            用你本周存的生词和短语编一篇兴趣主题短文，生词挖空，先填再核对——在语境里记比孤立卡片牢。
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={() => generate.mutate()}
        disabled={generate.isPending}
        className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-3 font-semibold text-[var(--on-accent)] disabled:opacity-50"
      >
        {generate.isPending && <Loader2 size={17} className="animate-spin" />}
        {generate.isPending ? "正在用你的生词编短文…" : result ? "再生成一篇" : "生成复习短文并挖空"}
      </button>
      {generate.error && <p className="mt-3 text-sm text-[var(--amber)]">生成失败，检查网络后再试。</p>}
      {result?.error && <p className="mt-3 text-sm leading-6 text-[var(--amber)]">{result.error}</p>}

      {result && !result.error && (
        <div className="mt-5">
          <h3 className="font-reading text-lg font-bold">{result.title}</h3>
          <p className="mt-1 text-xs text-[var(--dim)]">共 {blanks.length} 个空，填入本周生词（注意词形变化）</p>
          <div className="font-reading mt-3 text-[17px] leading-9">
            {clozeParts.map((part, i) => {
              if (i % 2 === 0) return <span key={i}>{part}</span>;
              const n = Number(part);
              const ok = checked && isCorrect(n);
              const bad = checked && !isCorrect(n);
              return (
                <span key={i} className="mx-0.5 inline-flex items-baseline gap-1 align-baseline">
                  <input
                    aria-label={`第 ${n} 个空`}
                    value={inputs[n] ?? ""}
                    onChange={(e) => setInputs((prev) => ({ ...prev, [n]: e.target.value }))}
                    placeholder={`(${n})`}
                    autoCapitalize="none"
                    autoCorrect="off"
                    className={`w-32 rounded-lg border px-2 py-0.5 text-[15px] outline-none ${
                      ok
                        ? "border-[var(--accent)] bg-[var(--surface-alt)]"
                        : bad
                          ? "border-red-400 bg-red-50 text-red-700"
                          : "border-[var(--border)] bg-[var(--bg)]"
                    }`}
                  />
                  {checked && (ok ? <Check size={15} className="text-[var(--accent)]" /> : (
                    <span className="font-ui text-[13px] font-semibold text-red-600">
                      {blanks[n - 1]?.word}
                    </span>
                  ))}
                </span>
              );
            })}
          </div>

          {!checked ? (
            <button
              type="button"
              onClick={() => setChecked(true)}
              className="mt-4 w-full rounded-xl border border-[var(--border)] px-4 py-3 font-semibold"
            >
              核对答案
            </button>
          ) : (
            <p role="status" className="mt-4 rounded-xl bg-[var(--surface-alt)] px-4 py-3 text-sm">
              答对 {score} / {blanks.length} 个。
              {score === blanks.length ? "全部记住，这批词可以往「熟」推进了。" : "错的空已标出正确答案，读一遍全文再记。"}
            </p>
          )}

          <div className="mt-4 flex flex-wrap gap-2">
            {blanks.map((a, i) => (
              <span key={i} className="rounded-full bg-[var(--amber-bg)] px-3 py-1.5 text-sm text-[var(--amber)]">
                {i + 1}. {a.word} · {a.meaningZh}
              </span>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowFull((v) => !v)}
            className="mt-4 text-sm font-medium text-[var(--accent)]"
          >
            {showFull ? "收起全文与译文" : "看全文与中文译文"}
          </button>
          {showFull && (
            <div className="mt-2">
              <p className="font-reading leading-8">{result.passage}</p>
              <button
                type="button"
                aria-label="朗读复习短文"
                onClick={() => speak(result.passage)}
                className="mt-2 flex items-center gap-1 text-sm text-[var(--dim)]"
              >
                <Volume2 size={15} /> 朗读全文
              </button>
              <p className="mt-3 rounded-xl bg-[var(--surface-alt)] p-3 text-[15px] leading-7 text-[var(--dim)]">
                {result.translationZh}
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function SettingsView(props: { profile: Home["profile"]; onSaved: () => void }) {
  const [level, setLevel] = useState(props.profile.level);
  const [interests, setInterests] = useState<string[]>(props.profile.interests);
  const [goal, setGoal] = useState(props.profile.dailyGoalMin);
  const [fontSize, setFontSize] = useState(props.profile.fontSize);
  const [lineHeight, setLineHeight] = useState(props.profile.lineHeightPct);
  const [theme, setTheme] = useState(props.profile.theme);
  const [inlineGloss, setInlineGlossState] = useState(props.profile.inlineGloss);
  const glossToggle = useMutation({
    mutationFn: (enabled: boolean) => api.setInlineGloss({ enabled }),
    onSuccess: () => props.onSaved(),
    onError: () => {},
  });
  const [savedNote, setSavedNote] = useState("");
  const [customInterest, setCustomInterest] = useState("");

  const save = useMutation({
    mutationFn: () =>
      api.updateProfile({
        level,
        interests,
        dailyGoalMin: goal,
        fontSize,
        lineHeightPct: lineHeight,
        theme: theme as "auto" | "light" | "dark" | "sepia",
        onboarded: true,
      }),
    onSuccess: () => {
      setSavedNote("已保存。明天的推荐会按新设置挑选，也可以去今日推荐点「换一批」立刻生效。");
      props.onSaved();
    },
    onError: () => setSavedNote("保存失败，再试一次。"),
  });

  const toggleInterest = (tag: string) =>
    setInterests((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));

  return (
    <div className="max-w-2xl">
      <h1 className="font-reading text-3xl font-bold">设置</h1>
      <p className="mt-1 text-sm leading-6 text-[var(--dim)]">
        水平与兴趣决定每日推荐挑什么、查词讲解到什么深度；改完保存即可。
      </p>

      <section className="mt-6 rounded-2xl bg-[var(--surface)] p-5">
        <h2 className="font-semibold">我的英语水平</h2>
        <div className="mt-3 flex flex-col gap-2">
          {LEVELS.map((lv) => (
            <label
              key={lv}
              className={`flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-3 ${
                level === lv ? "border-[var(--accent)] bg-[var(--surface-alt)] font-semibold" : "border-[var(--border)]"
              }`}
            >
              <input
                type="radio"
                name="level"
                value={lv}
                checked={level === lv}
                onChange={() => setLevel(lv)}
                className="h-5 w-5 accent-[var(--accent)]"
              />
              {lv}
            </label>
          ))}
        </div>
      </section>

      <section className="mt-4 rounded-2xl bg-[var(--surface)] p-5">
        <h2 className="font-semibold">感兴趣的领域（可多选）</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">每天还会加一篇你圈子之外的，帮你破信息茧房。</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {ALL_INTERESTS.map((tag) => (
            <button
              key={tag}
              type="button"
              aria-label={`兴趣 ${tag}`}
              aria-pressed={interests.includes(tag)}
              onClick={() => toggleInterest(tag)}
              className={`rounded-full px-4 py-2 text-sm font-medium ${
                interests.includes(tag)
                  ? "bg-[var(--accent)] text-[var(--on-accent)]"
                  : "bg-[var(--surface-alt)] text-[var(--dim)]"
              }`}
            >
              {tag}
            </button>
          ))}
        </div>
        <div className="mt-3 flex gap-2">
          <input value={customInterest} onChange={(e) => setCustomInterest(e.target.value)}
            placeholder="写下你喜欢的领域，比如：足球、烘焙…"
            aria-label="自定义兴趣领域"
            className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-2.5 text-sm outline-none focus:border-[var(--accent)]" />
          <button type="button" disabled={!customInterest.trim()}
            onClick={() => { setInterests((prev) => [...prev, customInterest.trim()]); setCustomInterest(""); }}
            className="shrink-0 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-40">
            添加
          </button>
        </div>
        <p className="mt-1 text-xs text-[var(--dim)]">保存后去今日推荐点「换一批」，AI 会按新领域找文章。</p>
      </section>

      <section className="mt-4 rounded-2xl bg-[var(--surface)] p-5">
        <h2 className="font-semibold">阅读习惯与外观</h2>
        <label className="mt-4 block text-sm">
          每日目标：{goal} 分钟
          <input
            aria-label="每日阅读目标分钟"
            type="range"
            min={5}
            max={60}
            step={5}
            value={goal}
            onChange={(e) => setGoal(Number(e.target.value))}
            className="mt-1 w-full accent-[var(--accent)]"
          />
        </label>
        <label className="mt-3 block text-sm">
          正文字号：{fontSize}px
          <input
            aria-label="正文字号"
            type="range"
            min={16}
            max={28}
            step={1}
            value={fontSize}
            onChange={(e) => setFontSize(Number(e.target.value))}
            className="mt-1 w-full accent-[var(--accent)]"
          />
        </label>
        <label className="mt-3 block text-sm">
          行距：{(lineHeight / 100).toFixed(2)}
          <input
            aria-label="行距"
            type="range"
            min={140}
            max={220}
            step={5}
            value={lineHeight}
            onChange={(e) => setLineHeight(Number(e.target.value))}
            className="mt-1 w-full accent-[var(--accent)]"
          />
        </label>
        <p className="font-reading mt-3 rounded-xl bg-[var(--surface-alt)] p-4" style={{ fontSize, lineHeight: lineHeight / 100 }}>
          The quick brown fox jumps over the lazy dog. Reading a little every day beats cramming once a month.
        </p>
        <button
          type="button"
          aria-label="行内小释义开关"
          aria-pressed={inlineGloss}
          onClick={() => {
            const next = !inlineGloss;
            setInlineGlossState(next);
            glossToggle.mutate(next);
          }}
          className={`mt-4 flex w-full items-center justify-between rounded-xl border px-4 py-3 text-left ${
            inlineGloss ? "border-[var(--accent)] bg-[var(--surface-alt)]" : "border-[var(--border)]"
          }`}
        >
          <span>
            <span className="block font-medium">行内小释义</span>
            <span className="block text-sm text-[var(--dim)]">
              生词上方直接显示简短中文义，不点开、不打断阅读（熟词不显示）
            </span>
          </span>
          <span className={`shrink-0 rounded-full px-3 py-1 text-sm font-semibold ${
            inlineGloss ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface-alt)] text-[var(--dim)]"
          }`}>
            {inlineGloss ? "开" : "关"}
          </span>
        </button>
        <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="阅读主题">
          {[
            ["auto", "跟随系统"],
            ["light", "浅色"],
            ["sepia", "护眼纸色"],
            ["dark", "深色"],
          ].map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-label={`主题 ${label}`}
              aria-pressed={theme === value}
              onClick={() => setTheme(value as string)}
              className={`rounded-full px-4 py-2 text-sm font-medium ${
                theme === value ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface-alt)] text-[var(--dim)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      <button
        type="button"
        onClick={() => save.mutate()}
        disabled={save.isPending || interests.length === 0}
        className="mt-5 w-full rounded-xl bg-[var(--accent)] px-4 py-3.5 font-semibold text-[var(--on-accent)] disabled:opacity-40"
      >
        {save.isPending ? "保存中…" : "保存设置"}
      </button>
      {interests.length === 0 && <p className="mt-2 text-sm text-[var(--amber)]">至少选一个感兴趣的领域。</p>}
      {savedNote && (
        <p role="status" className="mt-3 rounded-xl bg-[var(--surface-alt)] px-4 py-3 text-sm">
          {savedNote}
        </p>
      )}

      <section className="mt-4 rounded-2xl bg-[var(--surface)] p-5">
        <h2 className="font-semibold">数据备份与换设备</h2>
        <p className="mt-1 text-sm leading-6 text-[var(--dim)]">
          生词本、书架、进度都保存在这台设备的浏览器里，不上传服务器。换 iPad/手机或清理浏览器前，先导出备份文件，在新设备上导入即可恢复。
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={async () => {
            const res = await api.exportBackup({});
            downloadText(`lexlume-backup-${todayStr()}.json`, res.json, "application/json");
            setSavedNote("备份文件已下载，存到网盘或发给自己，换设备时导入。");
          }} className="flex items-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[var(--on-accent)]">
            <Download size={16} /> 导出备份
          </button>
          <label className="flex cursor-pointer items-center gap-2 rounded-xl bg-[var(--surface-alt)] px-4 py-2.5 text-sm font-semibold">
            导入备份
            <input type="file" accept=".json,application/json" className="hidden" aria-label="导入备份文件"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                try {
                  const res = await api.importBackup({ json: await f.text() });
                  setSavedNote(`恢复成功：${res.documents} 本书、${res.vocab} 个生词。刷新页面即可。`);
                  props.onSaved();
                } catch (err) {
                  setSavedNote(err instanceof Error ? err.message : "导入失败，确认选的是 Lexlume 备份文件。");
                }
              }} />
          </label>
        </div>
      </section>

      <UsagePanel />
    </div>
  );
}


// AI 用量与成本估算（为将来上架收费测算；价格为 2026-12 公开价）
const USAGE_LABELS: Record<string, string> = {
  lookup_word: "点词查词",
  explain_sentence: "拆长难句",
  translate_paragraph: "段落翻译",
  recommend_curation: "每日推荐·AI 挑选",
  recommend_web_search: "每日推荐·联网搜索",
  review_passage: "复习短文生成",
};
// USD per 1M tokens, DeepSeek public list prices checked 2026-12-31:
// deepseek-flash peak $0.30/$1.20, off-peak half; deepseek-v4-pro peak $1.32/$3.96.
const PRICE_TIERS = [
  { label: "DeepSeek Flash（非高峰）", input: 0.15, output: 0.6 },
  { label: "DeepSeek Flash（高峰）", input: 0.3, output: 1.2 },
];
const SEARCH_USD_PER_CALL = 0;
const USD_CNY = 7.2;

function UsagePanel() {
  const usage = useQuery({
    queryKey: ["usage-stats"],
    queryFn: () => api.usageStats({ days: 30 }),
  });
  const rows = usage.data?.rows ?? [];
  const costUsd = (tier: (typeof PRICE_TIERS)[number]) =>
    rows.reduce((sum, r) => {
      if (r.action === "recommend_web_search") return sum + r.calls * SEARCH_USD_PER_CALL;
      return sum + (r.estInputTokens * tier.input + r.estOutputTokens * tier.output) / 1_000_000;
    }, 0);
  return (
    <section className="mt-4 rounded-2xl bg-[var(--surface)] p-5" aria-label="AI 用量与成本估算">
      <h2 className="font-semibold">AI 用量与成本估算（近 30 天）</h2>
      <p className="mt-1 text-sm leading-6 text-[var(--dim)]">
        每次 AI 调用都记了次数和输入/输出规模，token 按字符构成估算（中文约 1 字 1 token、英文约 4 字符 1 token）；
        查词/拆句/翻译命中缓存不花钱。生词电台用设备自带语音合成，零成本。
        本站 AI 走免费额度优先：Cloudflare Workers AI 每天 10,000 Neurons 免费、智谱 glm-4.7-flash 免费档备用，
        试用期内实际支出为 0。下面折算是「若按 DeepSeek 公开价付费」的对照估算（2026-12-31 查：deepseek-flash 高峰输入 $0.30 / 输出 $1.20 每百万 token，非高峰半价；汇率 1 美元≈7.2 元），供将来上架测算。token 为接口回传的真实用量。
      </p>
      {usage.isPending && <p className="mt-3 text-sm text-[var(--dim)]">加载中…</p>}
      {usage.data && rows.length === 0 && (
        <p className="mt-3 text-sm text-[var(--dim)]">
          还没有用量记录。去读一篇文章、点几个词，这里就会开始累计。
        </p>
      )}
      {rows.length > 0 && (
        <>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[30rem] text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--border)] text-[var(--dim)]">
                  <th className="py-2 pr-2 font-medium">动作</th>
                  <th className="py-2 pr-2 font-medium">次数</th>
                  <th className="py-2 pr-2 font-medium">缓存命中</th>
                  <th className="py-2 pr-2 font-medium">单次输入 token</th>
                  <th className="py-2 font-medium">单次输出 token</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.action} className="border-b border-[var(--border)] last:border-0">
                    <td className="py-2 pr-2">{USAGE_LABELS[r.action] ?? r.action}</td>
                    <td className="py-2 pr-2">{r.calls}</td>
                    <td className="py-2 pr-2">{r.cachedCalls}</td>
                    <td className="py-2 pr-2">{r.action === "recommend_web_search" ? "—" : `约 ${r.avgInputTokens}`}</td>
                    <td className="py-2">{r.action === "recommend_web_search" ? "—" : `约 ${r.avgOutputTokens}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {PRICE_TIERS.map((tier) => (
              <p key={tier.label} className="rounded-xl bg-[var(--surface-alt)] px-4 py-3 text-sm">
                按{tier.label}折算，近 30 天用量约{" "}
                <strong>¥{(costUsd(tier) * USD_CNY).toFixed(2)}</strong>
                <span className="text-[var(--dim)]">（${costUsd(tier).toFixed(3)}）</span>
              </p>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Import: paste text / upload ebook file / paste URL
// ---------------------------------------------------------------------------

function ImportSheet(props: {
  onClose: () => void;
  onImported: (docId: number | null) => void;
}) {
  const [mode, setMode] = useState<"paste" | "file" | "url">("paste");
  const [title, setTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [kind, setKind] = useState<"article" | "book">("article");
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const importDoc = useMutation({
    mutationFn: (args: {
      title: string;
      author: string;
      kind: "article" | "book";
      sections: { heading: string; paragraphs: string[] }[];
    }) => api.importDocument(args),
    onSuccess: (res) => props.onImported(res.documentId),
    onError: (e) => {
      setBusy(false);
      setError(e instanceof Error ? e.message : "导入失败，再试一次。");
    },
  });

  const importUrl = useMutation({
    mutationFn: () => api.importUrl({ url: url.trim() }),
    onSuccess: (res) => {
      if (res.fetching) props.onImported(null);
      else setError(res.error ?? "导入失败，检查一下链接。");
    },
    onError: () => setError("导入失败，检查一下链接再试。"),
  });

  const submitPaste = () => {
    if (!title.trim()) return setError("给这篇起个标题吧。");
    if (text.trim().length < 50) return setError("正文太短了，粘贴完整的文章或章节。");
    setError("");
    setBusy(true);
    importDoc.mutate({ title: title.trim(), author: author.trim(), kind, sections: textToSections(text) });
  };

  const [progress, setProgress] = useState("");

  const handleFile = async (file: File) => {
    setError("");
    setBusy(true);
    setProgress(`正在解析《${file.name}》…`);
    try {
      const parsed = await parseEbookFile(file);
      // Upload page images (CBZ / scanned PDF) and swap placeholders for keys.
      const keys: string[] = [];
      for (let i = 0; i < parsed.images.length; i++) {
        setProgress(`正在保存页面图片 ${i + 1} / ${parsed.images.length}…`);
        const blob = parsed.images[i];
        if (!blob) continue;
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error("页面图片读取失败。"));
          reader.readAsDataURL(blob);
        });
        const mimeType = (
          ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(blob.type)
            ? blob.type
            : "image/jpeg"
        ) as "image/jpeg" | "image/png" | "image/webp" | "image/gif";
        const { key } = await api.uploadPageImage({
          dataBase64: dataUrl.split(",")[1] ?? "",
          mimeType,
        });
        keys.push(key);
      }
      const sections = parsed.sections.map((section) => ({
        heading: section.heading,
        paragraphs: section.paragraphs.map((p) => {
          const idx = p.match(/^\[\[img:(\d+)\]\]$/)?.[1];
          if (idx === undefined) return p;
          const key = keys[parseInt(idx, 10)];
          return key ? `[[img:key:${key}]]` : "（这一页图片导入失败）";
        }),
      }));
      setProgress("正在放进书架…");
      importDoc.mutate({
        title: title.trim() || parsed.title,
        author: author.trim() || parsed.author,
        kind: "book",
        sections,
      });
    } catch (e) {
      setBusy(false);
      setProgress("");
      setError(e instanceof Error ? e.message : "这个文件没能读出来，换一个试试。");
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/45 sm:items-center" role="dialog" aria-label="导入文章或书">
      <div className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-t-3xl bg-[var(--surface)] p-5 pb-safe text-[var(--text)] sm:rounded-3xl">
        <div className="flex items-center justify-between">
          <h2 className="font-reading text-xl font-bold">导入文章或书</h2>
          <button type="button" aria-label="关闭导入" onClick={props.onClose} className="rounded-lg p-2">
            <X size={20} />
          </button>
        </div>

        <div className="mt-4 flex rounded-full bg-[var(--surface-alt)] p-1 text-sm">
          {(
            [
              ["paste", "粘贴文本"],
              ["file", "上传文件"],
              ["url", "网页链接"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-label={label}
              onClick={() => setMode(value)}
              className={`flex-1 rounded-full px-3 py-2 ${mode === value ? "bg-[var(--surface)] font-semibold text-[var(--accent)]" : ""}`}
            >
              {label}
            </button>
          ))}
        </div>

        {mode !== "url" && (
          <div className="mt-4 grid gap-3">
            <label className="text-sm">
              标题{mode === "file" ? "（可留空，用文件名/书名）" : ""}
              <input
                aria-label="标题"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：The Making of Prince of Persia"
                className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 outline-none"
              />
            </label>
            <div className="flex gap-3">
              <label className="flex-1 text-sm">
                作者（可选）
                <input
                  aria-label="作者"
                  value={author}
                  onChange={(e) => setAuthor(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 outline-none"
                />
              </label>
              <label className="text-sm">
                类型
                <select
                  aria-label="类型"
                  value={kind}
                  onChange={(e) => setKind(e.target.value as "article" | "book")}
                  className="mt-1 block rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 outline-none"
                >
                  <option value="article">文章</option>
                  <option value="book">书</option>
                </select>
              </label>
            </div>
          </div>
        )}

        {mode === "paste" && (
          <>
            <label className="mt-3 block text-sm">
              英文正文（段落之间空一行；以 Chapter 或 # 开头的行会变成章节）
              <textarea
                aria-label="英文正文"
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={9}
                placeholder="Paste the English text here…"
                className="font-reading mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 leading-6 outline-none"
              />
            </label>
            <button
              type="button"
              onClick={submitPaste}
              disabled={busy}
              className="mt-4 w-full rounded-xl bg-[var(--accent)] px-4 py-3.5 font-semibold text-[var(--on-accent)] disabled:opacity-50"
            >
              {busy ? "导入中…" : "导入并开始读"}
            </button>
          </>
        )}

        {mode === "file" && (
          <div className="mt-4">
            <label className="flex cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-[var(--border)] px-4 py-8 text-center">
              <BookOpen size={28} className="text-[var(--accent)]" />
              <span className="font-semibold">选择电子书文件</span>
              <span className="text-sm leading-6 text-[var(--dim)]">
                支持 {SUPPORTED_FORMATS}，也支持 ZIP（内含上述格式或图片页）。
                <br />
                自动按章节/页拆分，文件只在你的设备上解析，正文存进书架。
                带 DRM 或密码保护的文件无法导入，会给出提示。
              </span>
              <input
                aria-label="选择文件"
                type="file"
                accept=".epub,.pdf,.mobi,.azw,.azw3,.prc,.fb2,.docx,.odt,.rtf,.html,.htm,.xhtml,.txt,.md,.markdown,.cbz,.zip"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleFile(file);
                }}
              />
            </label>
            {busy && (
              <p role="status" className="mt-3 flex items-center gap-2 text-sm text-[var(--dim)]">
                <Loader2 className="animate-spin" size={16} /> {progress || "解析导入中…"}
              </p>
            )}
          </div>
        )}

        {mode === "url" && (
          <>
            <label className="mt-4 block text-sm">
              文章链接（免费可读的英文文章）
              <input
                aria-label="文章链接"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://…"
                inputMode="url"
                className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 outline-none"
              />
            </label>
            <p className="mt-2 text-sm leading-6 text-[var(--dim)]">
              会在后台抓取全文放进书架，一般一两分钟。付费墙文章抓不到全文，可以改用粘贴文本。
            </p>
            <button
              type="button"
              onClick={() => {
                if (!/^https?:\/\//.test(url.trim())) return setError("链接要以 https:// 开头。");
                setError("");
                importUrl.mutate();
              }}
              disabled={importUrl.isPending}
              className="mt-4 w-full rounded-xl bg-[var(--accent)] px-4 py-3.5 font-semibold text-[var(--on-accent)] disabled:opacity-50"
            >
              {importUrl.isPending ? "启动抓取中…" : "抓取并导入"}
            </button>
          </>
        )}

        {error && (
          <p role="alert" className="mt-3 rounded-xl bg-[var(--amber-bg)] px-4 py-3 text-sm text-[var(--amber)]">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
