// Pure logic for the AI proxy: templated prompts, input validation, limits.
// No arbitrary prompt passthrough — clients pick an action and fill fields;
// the model, system prompt and output shape are fixed here server-side.

export const LIMITS = {
  lookup_word: 100,       // per IP per day
  explain_sentence: 30,
  translate_paragraph: 30,
  review_passage: 3,
  fetch: 20,
};

const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function buildRequest(action, body) {
  const level = str(body.level, 60) || "六级以上 · 冲刺 GRE 词汇";
  switch (action) {
    case "lookup_word": {
      const word = str(body.word, 80);
      const sentence = str(body.sentence, 2000);
      if (!word) throw new Error("word required");
      return {
        maxTokens: 600,
        prompt:
          `A Chinese reader (level: ${level}) is reading English and tapped the word/phrase "${word}"` +
          (sentence ? ` in this sentence: "${sentence}"` : "") +
          `. Explain the meaning that fits THIS context (not a list of all dictionary senses). ` +
          `Return JSON with keys: lemma, phonetic (IPA), pos, meaningZh (concise Chinese meaning for this context), ` +
          `explanationEn (simple English, easier than the target word), exampleEn (one natural example sentence, ` +
          `different from the source sentence), exampleZh (its Chinese translation), ` +
          `collocation (a common collocation or short usage note in Chinese).`,
        fields: ["lemma", "phonetic", "pos", "meaningZh", "explanationEn", "exampleEn", "exampleZh", "collocation"],
      };
    }
    case "explain_sentence": {
      const sentence = str(body.sentence, 3000);
      if (!sentence) throw new Error("sentence required");
      return {
        maxTokens: 900,
        prompt:
          `A Chinese reader (level: ${level}) finds this English sentence hard:\n"${sentence}"\n\n` +
          `Return JSON with keys: translationZh (natural, accurate Chinese translation), ` +
          `simplifiedEn (simplified-English rewrite keeping the full meaning, split into shorter sentences if needed), ` +
          `structureZh (brief Chinese structure breakdown: main clause, modifiers, what refers to what; practical, not jargon), ` +
          `keyWords (array of 2-4 objects {word, meaningZh} worth learning from this sentence).`,
        fields: ["translationZh", "simplifiedEn", "structureZh", "keyWords"],
      };
    }
    case "translate_paragraph": {
      const paragraph = str(body.paragraph, 6000);
      if (!paragraph) throw new Error("paragraph required");
      return {
        maxTokens: 1500,
        prompt:
          `Translate this English paragraph into natural, fluent Chinese. Keep names and terms accurate; ` +
          `do not add commentary. Return JSON with one key: translationZh.\n\n"${paragraph}"`,
        fields: ["translationZh"],
      };
    }
    case "review_passage": {
      const words = Array.isArray(body.words) ? body.words.slice(0, 10) : [];
      const clean = words
        .map((w) => ({ lemma: str(w?.lemma, 80), meaningZh: str(w?.meaningZh, 200) }))
        .filter((w) => w.lemma);
      if (clean.length < 4) throw new Error("at least 4 words required");
      const interests = Array.isArray(body.interests)
        ? body.interests.map((x) => str(x, 30)).filter(Boolean).slice(0, 8).join("、")
        : "";
      const wordList = clean.map((w, i) => `${i + 1}. ${w.lemma} — ${w.meaningZh}`).join("\n");
      return {
        maxTokens: 2000,
        prompt:
          `Write a short English passage (200-260 words) for a Chinese reader (level: ${level})` +
          (interests ? ` whose interests are: ${interests}` : "") +
          `. Theme it around one of her interests (finance/economics if it fits the words naturally). ` +
          `The passage MUST use each of these target words/phrases exactly once, in a natural form ` +
          `(inflection allowed), and otherwise stay readable at her level:\n${wordList}\n\n` +
          `Return JSON with keys: title (short Chinese title), passage, ` +
          `cloze (the SAME passage with each target word/phrase replaced by a numbered blank like ____(1) ____(2) in order of appearance), ` +
          `translationZh (natural Chinese translation of the full passage), ` +
          `answers (array in blank order of {word: exact form used, meaningZh}).`,
        fields: ["title", "passage", "cloze", "translationZh", "answers"],
      };
    }
    default:
      throw new Error("unknown action");
  }
}

export function pickFields(data, fields) {
  const out = {};
  for (const f of fields) {
    const v = data?.[f];
    if (f === "keyWords" || f === "answers") {
      out[f] = Array.isArray(v)
        ? v.slice(0, 12).map((x) => ({
            word: str(x?.word, 80), meaningZh: str(x?.meaningZh, 200),
          })).filter((x) => x.word)
        : [];
    } else {
      out[f] = typeof v === "string" ? v.slice(0, 8000) : "";
    }
  }
  return out;
}

// SSRF guard for /api/fetch: public http(s) only, no credentials, no
// localhost / private / link-local hostnames.
export function validateFetchUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return null;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b] = host.split(".").map(Number);
    if (a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) || (a === 169 && b === 254)) return null;
  }
  if (host.includes(":")) return null; // IPv6 literal
  return u.toString();
}

// Minimal readability: pull <p> text out of article HTML.
export function extractArticle(html, url) {
  const title = decodeEntities(
    (html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1] ??
     html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] ?? "").trim());
  const author = decodeEntities(
    (html.match(/<meta[^>]+name=["']author["'][^>]+content=["']([^"']+)["']/i)?.[1] ?? "").trim());
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
    .replace(/<header[\s\S]*?<\/header>/gi, " ")
    .replace(/<footer[\s\S]*?<\/footer>/gi, " ")
    .replace(/<aside[\s\S]*?<\/aside>/gi, " ");
  const paragraphs = [];
  for (const m of body.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)) {
    const text = decodeEntities(m[1].replace(/<[^>]+>/g, " "))
      .replace(/\s+/g, " ").trim();
    if (text.length >= 80 && /[a-zA-Z]{3}/.test(text)) paragraphs.push(text);
    if (paragraphs.length >= 200) break;
  }
  let sourceName = "";
  try { sourceName = new URL(url).hostname.replace(/^www\./, ""); } catch { /* keep empty */ }
  return {
    title: title.slice(0, 500), author: author.slice(0, 200), sourceName,
    sections: paragraphs.length ? [{ heading: "", paragraphs }] : [],
  };
}

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}
