// Client-side ebook parsers for Lexlume 阅光.
//
// Everything is parsed in the browser; only the extracted text (and, for
// comic / scanned books, resized page images) is sent to the shelf.
// Supported: EPUB, PDF (text layer; scanned PDFs fall back to embedded
// page images), MOBI / AZW / AZW3 / PRC (PalmDOC compression), FB2
// (+ .fb2.zip), DOCX, ODT, RTF, HTML, TXT, Markdown, CBZ, and ZIP
// archives containing any of the above. DRM-protected or encrypted
// files produce a clear message instead of a crash.

export interface Section {
  heading: string;
  paragraphs: string[];
}

export interface ParsedBook {
  title: string;
  author: string;
  sections: Section[];
  /** Page images; paragraphs reference them as `[[img:<index>]]`. */
  images: Blob[];
}

export const SUPPORTED_FORMATS =
  "EPUB · PDF · MOBI / AZW3 · FB2 · DOCX · ODT · RTF · HTML · TXT · Markdown · CBZ 漫画";

const MAX_SECTIONS = 1900;
const MAX_PARA_CHARS = 18000;
const MAX_IMAGE_PAGES = 500;

function cleanText(s: string): string {
  return s.replace(/ /g, " ").replace(/[ \t]+/g, " ").trim();
}

/** Split over-long paragraphs and drop empties so the server schema accepts them. */
function finalize(book: ParsedBook): ParsedBook {
  const sections: Section[] = [];
  for (const section of book.sections) {
    const paragraphs: string[] = [];
    for (const raw of section.paragraphs) {
      const para = raw.startsWith("[[img:") ? raw : cleanText(raw);
      if (!para) continue;
      if (para.length <= MAX_PARA_CHARS) {
        paragraphs.push(para);
      } else {
        let rest = para;
        while (rest.length > MAX_PARA_CHARS) {
          let cut = rest.lastIndexOf(". ", MAX_PARA_CHARS);
          if (cut < MAX_PARA_CHARS / 2) cut = MAX_PARA_CHARS;
          paragraphs.push(rest.slice(0, cut + 1).trim());
          rest = rest.slice(cut + 1).trim();
        }
        if (rest) paragraphs.push(rest);
      }
    }
    if (paragraphs.length > 0) {
      sections.push({ heading: section.heading.slice(0, 280), paragraphs });
    }
    if (sections.length >= MAX_SECTIONS) break;
  }
  if (sections.length === 0) {
    throw new Error("这个文件里没读到正文内容，换一个文件试试。");
  }
  return { ...book, sections };
}

export function textToSections(text: string): Section[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const sections: Section[] = [];
  let current: Section = { heading: "", paragraphs: [] };
  let buffer: string[] = [];
  const flushBuffer = () => {
    const para = buffer.join(" ").trim();
    if (para) current.paragraphs.push(para);
    buffer = [];
  };
  const flushSection = () => {
    flushBuffer();
    if (current.paragraphs.length > 0) sections.push(current);
  };
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const headingMatch = line.match(/^#{1,3}\s+(.+)$/) ?? line.match(/^(chapter\s+[\divxlc]+.*)$/i);
    if (headingMatch?.[1] && line.length < 120) {
      flushSection();
      current = { heading: headingMatch[1].trim(), paragraphs: [] };
    } else if (line === "") {
      flushBuffer();
    } else {
      buffer.push(line.replace(/^#{1,6}\s+/, ""));
    }
  }
  flushSection();
  return sections.length ? sections : [{ heading: "", paragraphs: [text.trim()] }];
}

/** HTML document/fragment -> sections (h1-h3 start a new section). */
export function htmlToSections(html: string): Section[] {
  const page = new DOMParser().parseFromString(html, "text/html");
  page.querySelectorAll("script, style, nav, header, footer").forEach((el) => el.remove());
  const blocks = Array.from(
    page.querySelectorAll("h1, h2, h3, h4, p, li, blockquote, pre, div"),
  ).filter((el) => {
    // Skip containers whose text is already covered by child blocks.
    if (el.tagName === "DIV" || el.tagName === "LI" || el.tagName === "BLOCKQUOTE") {
      return !el.querySelector("p, li, h1, h2, h3, h4, blockquote");
    }
    return true;
  });
  const sections: Section[] = [];
  let current: Section = { heading: "", paragraphs: [] };
  const flush = () => {
    if (current.paragraphs.length > 0) sections.push(current);
  };
  for (const el of blocks) {
    const text = cleanText(el.textContent ?? "");
    if (!text) continue;
    if (/^H[1-3]$/.test(el.tagName) && text.length < 200) {
      flush();
      current = { heading: text, paragraphs: [] };
    } else {
      current.paragraphs.push(text);
    }
  }
  flush();
  if (sections.length === 0) {
    const text = cleanText(page.body?.textContent ?? "");
    if (text) return textToSections(text);
  }
  return sections;
}

// ---------------------------------------------------------------------------
// ZIP (EPUB / DOCX / ODT / CBZ / FB2.zip) — stored + deflate via native streams
// ---------------------------------------------------------------------------

interface ZipEntry {
  name: string;
  encrypted: boolean;
  bytes: () => Promise<Uint8Array>;
  text: () => Promise<string>;
}

async function inflate(data: Uint8Array, format: "deflate-raw" | "deflate"): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream(format));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function unzip(buf: Uint8Array): Promise<Map<string, ZipEntry>> {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("这个文件不是有效的 ZIP 结构（可能已损坏）。");
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const entries = new Map<string, ZipEntry>();
  const decoder = new TextDecoder("utf-8");
  for (let n = 0; n < count; n++) {
    if (offset + 46 > buf.length || view.getUint32(offset, true) !== 0x02014b50) break;
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(buf.slice(offset + 46, offset + 46 + nameLen));
    const encrypted = (flags & 0x1) !== 0;
    const bytes = async (): Promise<Uint8Array> => {
      if (encrypted) {
        throw new Error("这个文件带密码/DRM 加密，无法导入。请先在原阅读器里解除保护，或导入无 DRM 的版本。");
      }
      const localNameLen = view.getUint16(localOffset + 26, true);
      const localExtraLen = view.getUint16(localOffset + 28, true);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      const compressed = buf.slice(dataStart, dataStart + compressedSize);
      if (method === 0) return compressed;
      if (method !== 8) throw new Error("这个文件用了不支持的压缩方式，无法解析。");
      return inflate(compressed, "deflate-raw");
    };
    entries.set(name, {
      name,
      encrypted,
      bytes,
      text: async () => decoder.decode(await bytes()),
    });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function findEntry(entries: Map<string, ZipEntry>, predicate: (name: string) => boolean) {
  for (const entry of entries.values()) {
    if (predicate(entry.name)) return entry;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// EPUB
// ---------------------------------------------------------------------------

async function parseEpub(file: File, buf: Uint8Array): Promise<ParsedBook> {
  const entries = await unzip(buf);
  // Adobe / Apple DRM markers. (encryption.xml alone may just be font
  // obfuscation, which is fine; rights.xml means real DRM.)
  if (entries.has("META-INF/rights.xml")) {
    throw new Error("这本 EPUB 带 DRM 保护，无法导入。请导入无 DRM 的版本（例如从出版社或 Humble Bundle 下载的无 DRM 版）。");
  }
  const encryption = entries.get("META-INF/encryption.xml");
  if (encryption) {
    const xml = await encryption.text();
    if (/CipherReference[^>]*URI="[^"]*\.(x?html|xml)"/i.test(xml)) {
      throw new Error("这本 EPUB 的正文被加密（DRM），无法导入。请导入无 DRM 的版本。");
    }
  }
  const containerEntry = entries.get("META-INF/container.xml");
  if (!containerEntry) throw new Error("这个 EPUB 结构不完整（缺 container.xml）。");
  const opfPath = (await containerEntry.text()).match(/full-path="([^"]+)"/)?.[1];
  const opfEntry = opfPath ? entries.get(opfPath) : undefined;
  if (!opfPath || !opfEntry) throw new Error("这个 EPUB 里找不到目录文件。");
  const doc = new DOMParser().parseFromString(await opfEntry.text(), "application/xml");
  const title =
    doc.getElementsByTagName("dc:title")[0]?.textContent?.trim() || stripExt(file.name);
  const author = doc.getElementsByTagName("dc:creator")[0]?.textContent?.trim() ?? "";
  const opfDir = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1) : "";
  const manifest = new Map<string, string>();
  for (const item of Array.from(doc.getElementsByTagName("item"))) {
    const id = item.getAttribute("id");
    const href = item.getAttribute("href");
    if (id && href) manifest.set(id, href);
  }
  const spineIds = Array.from(doc.getElementsByTagName("itemref"))
    .map((el) => el.getAttribute("idref"))
    .filter((x): x is string => Boolean(x));
  const sections: Section[] = [];
  for (const id of spineIds) {
    const href = manifest.get(id);
    if (!href) continue;
    const path = opfDir + decodeURIComponent(href.split("#")[0] ?? href);
    const entry = entries.get(path) ?? entries.get(decodeURIComponent(href));
    if (!entry) continue;
    sections.push(...htmlToSections(await entry.text()));
  }
  if (sections.length === 0) throw new Error("这个 EPUB 里没读到正文段落。");
  return finalize({ title, author, sections, images: [] });
}

// ---------------------------------------------------------------------------
// DOCX / ODT
// ---------------------------------------------------------------------------

async function parseDocx(file: File, buf: Uint8Array): Promise<ParsedBook> {
  const entries = await unzip(buf);
  const docEntry = entries.get("word/document.xml");
  if (!docEntry) throw new Error("这个 DOCX 结构不完整，读不到正文。");
  let title = stripExt(file.name);
  let author = "";
  const core = entries.get("docProps/core.xml");
  if (core) {
    const coreDoc = new DOMParser().parseFromString(await core.text(), "application/xml");
    title = coreDoc.getElementsByTagName("dc:title")[0]?.textContent?.trim() || title;
    author = coreDoc.getElementsByTagName("dc:creator")[0]?.textContent?.trim() ?? "";
  }
  const doc = new DOMParser().parseFromString(await docEntry.text(), "application/xml");
  const sections: Section[] = [];
  let current: Section = { heading: "", paragraphs: [] };
  for (const p of Array.from(doc.getElementsByTagName("w:p"))) {
    const style = p.getElementsByTagName("w:pStyle")[0]?.getAttribute("w:val") ?? "";
    const text = cleanText(
      Array.from(p.getElementsByTagName("w:t"))
        .map((t) => t.textContent ?? "")
        .join(""),
    );
    if (!text) continue;
    if (/^Heading[12]$/i.test(style) && text.length < 200) {
      if (current.paragraphs.length) sections.push(current);
      current = { heading: text, paragraphs: [] };
    } else {
      current.paragraphs.push(text);
    }
  }
  if (current.paragraphs.length) sections.push(current);
  return finalize({ title, author, sections, images: [] });
}

async function parseOdt(file: File, buf: Uint8Array): Promise<ParsedBook> {
  const entries = await unzip(buf);
  const content = entries.get("content.xml");
  if (!content) throw new Error("这个 ODT 结构不完整，读不到正文。");
  const doc = new DOMParser().parseFromString(await content.text(), "application/xml");
  const sections: Section[] = [];
  let current: Section = { heading: "", paragraphs: [] };
  const walk = (node: Element) => {
    for (const child of Array.from(node.children)) {
      const tag = child.tagName;
      if (tag === "text:h") {
        const text = cleanText(child.textContent ?? "");
        if (text && text.length < 200) {
          if (current.paragraphs.length) sections.push(current);
          current = { heading: text, paragraphs: [] };
          continue;
        }
      }
      if (tag === "text:p") {
        const text = cleanText(child.textContent ?? "");
        if (text) current.paragraphs.push(text);
      } else {
        walk(child);
      }
    }
  };
  const body = doc.getElementsByTagName("office:text")[0];
  if (body) walk(body);
  if (current.paragraphs.length) sections.push(current);
  return finalize({ title: stripExt(file.name), author: "", sections, images: [] });
}

// ---------------------------------------------------------------------------
// FB2
// ---------------------------------------------------------------------------

function parseFb2Xml(file: File, xml: string): ParsedBook {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const title =
    doc.getElementsByTagName("book-title")[0]?.textContent?.trim() || stripExt(file.name);
  const authorEl = doc.getElementsByTagName("author")[0];
  const author = authorEl
    ? cleanText(
        ["first-name", "middle-name", "last-name"]
          .map((t) => authorEl.getElementsByTagName(t)[0]?.textContent?.trim() ?? "")
          .filter(Boolean)
          .join(" "),
      )
    : "";
  const sections: Section[] = [];
  const bodies = Array.from(doc.getElementsByTagName("body")).filter(
    (b) => !b.getAttribute("name"), // skip notes body
  );
  const collect = (sectionEl: Element) => {
    const heading = cleanText(
      Array.from(sectionEl.children).find((c) => c.tagName === "title")?.textContent ?? "",
    ).slice(0, 280);
    const paragraphs: string[] = [];
    const walk = (node: Element) => {
      for (const child of Array.from(node.children)) {
        if (child.tagName === "p" || child.tagName === "subtitle" || child.tagName === "text-author") {
          const text = cleanText(child.textContent ?? "");
          if (text) paragraphs.push(text);
        } else if (child.tagName === "section") {
          // nested section becomes its own section later
        } else if (child.tagName !== "title" && child.tagName !== "epigraph") {
          walk(child);
        } else if (child.tagName === "epigraph") {
          walk(child);
        }
      }
    };
    walk(sectionEl);
    if (paragraphs.length) sections.push({ heading, paragraphs });
    for (const child of Array.from(sectionEl.children)) {
      if (child.tagName === "section") collect(child);
    }
  };
  for (const body of bodies) {
    const topSections = Array.from(body.children).filter((c) => c.tagName === "section");
    if (topSections.length) topSections.forEach(collect);
    else {
      const paragraphs = Array.from(body.getElementsByTagName("p"))
        .map((p) => cleanText(p.textContent ?? ""))
        .filter(Boolean);
      if (paragraphs.length) sections.push({ heading: "", paragraphs });
    }
  }
  return finalize({ title, author, sections, images: [] });
}

// ---------------------------------------------------------------------------
// RTF
// ---------------------------------------------------------------------------

function parseRtf(file: File, rtf: string): ParsedBook {
  const skipGroups = new Set([
    "fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "header",
    "footer", "footnote", "annotation", "themedata", "colorschememapping",
    "latentstyles", "datastore", "generator", "filetbl", "revtbl", "rsidtbl",
  ]);
  let out = "";
  let i = 0;
  const stack: boolean[] = []; // true = skipping this group
  let skipping = false;
  let ucSkip = 1;
  let pendingSkipChars = 0;
  const cp1252 = new TextDecoder("windows-1252");
  while (i < rtf.length) {
    const ch = rtf[i] ?? "";
    if (ch === "{") {
      stack.push(skipping);
      i++;
    } else if (ch === "}") {
      skipping = stack.pop() ?? false;
      i++;
    } else if (ch === "\\") {
      const rest = rtf.slice(i + 1);
      const hex = rest.match(/^'([0-9a-fA-F]{2})/);
      if (hex?.[1]) {
        if (!skipping && pendingSkipChars === 0) {
          out += cp1252.decode(new Uint8Array([parseInt(hex[1], 16)]));
        } else if (pendingSkipChars > 0) pendingSkipChars--;
        i += 4;
        continue;
      }
      const word = rest.match(/^([a-zA-Z]+)(-?\d+)? ?/);
      if (word?.[1]) {
        const name = word[1];
        const arg = word[2] ? parseInt(word[2], 10) : null;
        if (skipGroups.has(name)) skipping = true;
        else if (!skipping) {
          if (name === "par" || name === "sect") out += "\n\n";
          else if (name === "line") out += "\n";
          else if (name === "tab") out += " ";
          else if (name === "uc" && arg !== null) ucSkip = arg;
          else if (name === "u" && arg !== null) {
            out += String.fromCodePoint(arg < 0 ? arg + 65536 : arg);
            pendingSkipChars = ucSkip;
          }
        }
        i += 1 + word[0].length;
        continue;
      }
      const symbol = rest[0] ?? "";
      if (!skipping) {
        if (symbol === "\\" || symbol === "{" || symbol === "}") out += symbol;
        else if (symbol === "~") out += " ";
        else if (symbol === "*") skipping = true;
      }
      i += 2;
    } else if (ch === "\r" || ch === "\n") {
      i++;
    } else {
      if (!skipping) {
        if (pendingSkipChars > 0) pendingSkipChars--;
        else out += ch;
      }
      i++;
    }
  }
  return finalize({
    title: stripExt(file.name),
    author: "",
    sections: textToSections(out),
    images: [],
  });
}

// ---------------------------------------------------------------------------
// PDF — text layer extraction; scanned PDFs fall back to embedded page images
// ---------------------------------------------------------------------------

const WIN_ANSI_HIGH: Record<number, string> = {
  0x80: "€", 0x82: "‚", 0x83: "ƒ", 0x84: "„", 0x85: "…", 0x86: "†",
  0x87: "‡", 0x88: "ˆ", 0x89: "‰", 0x8a: "Š", 0x8b: "‹", 0x8c: "Œ",
  0x8e: "Ž", 0x91: "‘", 0x92: "’", 0x93: "“", 0x94: "”", 0x95: "•",
  0x96: "–", 0x97: "—", 0x98: "˜", 0x99: "™", 0x9a: "š", 0x9b: "›",
  0x9c: "œ", 0x9e: "ž", 0x9f: "Ÿ",
};

function decodeWinAnsi(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) {
    s += WIN_ANSI_HIGH[b] ?? String.fromCharCode(b);
  }
  return s;
}

function latin1(bytes: Uint8Array): string {
  let s = "";
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return s;
}

interface PdfObject {
  id: number;
  dict: string;
  stream: Uint8Array | null;
}

function parsePdfObjects(buf: Uint8Array): Map<number, PdfObject> {
  const text = latin1(buf);
  const objects = new Map<number, PdfObject>();
  const re = /(\d+)\s+\d+\s+obj\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const id = parseInt(m[1] ?? "0", 10);
    const start = m.index + m[0].length;
    const endObj = text.indexOf("endobj", start);
    if (endObj < 0) break;
    const streamIdx = text.indexOf("stream", start);
    let dict: string;
    let stream: Uint8Array | null = null;
    if (streamIdx >= 0 && streamIdx < endObj) {
      dict = text.slice(start, streamIdx);
      let dataStart = streamIdx + "stream".length;
      if (text[dataStart] === "\r") dataStart++;
      if (text[dataStart] === "\n") dataStart++;
      const endStream = text.indexOf("endstream", dataStart);
      if (endStream >= 0) {
        let dataEnd = endStream;
        if (text[dataEnd - 1] === "\n") dataEnd--;
        if (text[dataEnd - 1] === "\r") dataEnd--;
        stream = buf.slice(dataStart, dataEnd);
      }
    } else {
      dict = text.slice(start, endObj);
    }
    objects.set(id, { id, dict, stream });
    re.lastIndex = endObj + 6;
  }
  return objects;
}

async function decodePdfStream(obj: PdfObject): Promise<Uint8Array | null> {
  if (!obj.stream) return null;
  if (/FlateDecode/.test(obj.dict)) {
    try {
      return await inflate(obj.stream, "deflate");
    } catch {
      try {
        return await inflate(obj.stream, "deflate-raw");
      } catch {
        return null;
      }
    }
  }
  if (/DCTDecode|JPXDecode|CCITTFaxDecode|JBIG2Decode/.test(obj.dict)) return null;
  return obj.stream;
}

/** Parse a ToUnicode CMap into code -> unicode string. */
function parseCMap(text: string): Map<number, string> {
  const map = new Map<number, string>();
  const hexToStr = (hex: string) => {
    let s = "";
    for (let i = 0; i + 4 <= hex.length; i += 4) {
      s += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
    }
    return s;
  };
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of (block[1] ?? "").matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      if (pair[1] && pair[2]) map.set(parseInt(pair[1], 16), hexToStr(pair[2]));
    }
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const line of (block[1] ?? "").matchAll(
      /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g,
    )) {
      const lo = parseInt(line[1] ?? "0", 16);
      const hi = parseInt(line[2] ?? "0", 16);
      if (line[4]) {
        const base = parseInt(line[4].slice(-4), 16);
        const prefix = line[4].length > 4 ? hexToStr(line[4].slice(0, -4)) : "";
        for (let code = lo; code <= hi && code - lo < 10000; code++) {
          map.set(code, prefix + String.fromCharCode(base + (code - lo)));
        }
      } else if (line[5]) {
        const targets = [...line[5].matchAll(/<([0-9A-Fa-f]+)>/g)];
        targets.forEach((t, idx) => {
          if (t[1]) map.set(lo + idx, hexToStr(t[1]));
        });
      }
    }
  }
  return map;
}

/** Extract text from one PDF content stream. */
function pdfContentText(
  content: string,
  fontCMaps: Map<string, Map<number, string>>,
): string {
  let out = "";
  let currentFont = "";
  let i = 0;
  const readLiteral = (start: number): { bytes: Uint8Array; next: number } => {
    const bytes: number[] = [];
    let depth = 1;
    let j = start + 1;
    while (j < content.length && depth > 0) {
      const c = content[j] ?? "";
      if (c === "\\") {
        const n = content[j + 1] ?? "";
        if (n === "n") { bytes.push(10); j += 2; }
        else if (n === "r") { bytes.push(13); j += 2; }
        else if (n === "t") { bytes.push(9); j += 2; }
        else if (n === "(" || n === ")" || n === "\\") { bytes.push(n.charCodeAt(0)); j += 2; }
        else if (/[0-7]/.test(n)) {
          const oct = content.slice(j + 1, j + 4).match(/^[0-7]{1,3}/)?.[0] ?? n;
          bytes.push(parseInt(oct, 8));
          j += 1 + oct.length;
        } else if (n === "\n") j += 2;
        else if (n === "\r") j += content[j + 2] === "\n" ? 3 : 2;
        else { bytes.push(n.charCodeAt(0)); j += 2; }
      } else if (c === "(") {
        depth++;
        bytes.push(40);
        j++;
      } else if (c === ")") {
        depth--;
        if (depth > 0) bytes.push(41);
        j++;
      } else {
        bytes.push(c.charCodeAt(0) & 0xff);
        j++;
      }
    }
    return { bytes: new Uint8Array(bytes), next: j };
  };
  const readHex = (start: number): { bytes: Uint8Array; next: number } => {
    const end = content.indexOf(">", start);
    const hex = content.slice(start + 1, end < 0 ? content.length : end).replace(/\s+/g, "");
    const padded = hex.length % 2 ? hex + "0" : hex;
    const bytes = new Uint8Array(padded.length / 2);
    for (let k = 0; k < bytes.length; k++) {
      bytes[k] = parseInt(padded.slice(k * 2, k * 2 + 2), 16);
    }
    return { bytes, next: end < 0 ? content.length : end + 1 };
  };
  const decode = (bytes: Uint8Array): string => {
    const cmap = fontCMaps.get(currentFont);
    if (cmap && cmap.size > 0) {
      let s = "";
      for (let k = 0; k + 1 < bytes.length; k += 2) {
        const code = ((bytes[k] ?? 0) << 8) | (bytes[k + 1] ?? 0);
        s += cmap.get(code) ?? "";
      }
      if (s) return s;
    }
    // UTF-16BE with BOM (some generators)
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      let s = "";
      for (let k = 2; k + 1 < bytes.length; k += 2) {
        s += String.fromCharCode(((bytes[k] ?? 0) << 8) | (bytes[k + 1] ?? 0));
      }
      return s;
    }
    return decodeWinAnsi(bytes);
  };

  // Tokenize: strings, hex strings, names, numbers, operators, arrays.
  type Tok =
    | { t: "str"; v: Uint8Array }
    | { t: "name"; v: string }
    | { t: "num"; v: number }
    | { t: "op"; v: string }
    | { t: "arr"; v: Tok[] };
  const stack: Tok[] = [];
  const tokenizeArray = (start: number): { arr: Tok[]; next: number } => {
    const arr: Tok[] = [];
    let j = start + 1;
    while (j < content.length && content[j] !== "]") {
      const c = content[j] ?? "";
      if (c === "(") {
        const r = readLiteral(j);
        arr.push({ t: "str", v: r.bytes });
        j = r.next;
      } else if (c === "<" && content[j + 1] !== "<") {
        const r = readHex(j);
        arr.push({ t: "str", v: r.bytes });
        j = r.next;
      } else if (/[-0-9.]/.test(c)) {
        const num = content.slice(j).match(/^-?\d*\.?\d+/)?.[0] ?? "0";
        arr.push({ t: "num", v: parseFloat(num) });
        j += num.length;
      } else {
        j++;
      }
    }
    return { arr, next: j + 1 };
  };

  while (i < content.length) {
    const c = content[i] ?? "";
    if (c === "(") {
      const r = readLiteral(i);
      stack.push({ t: "str", v: r.bytes });
      i = r.next;
    } else if (c === "<" && content[i + 1] !== "<") {
      const r = readHex(i);
      stack.push({ t: "str", v: r.bytes });
      i = r.next;
    } else if (c === "[") {
      const r = tokenizeArray(i);
      stack.push({ t: "arr", v: r.arr });
      i = r.next;
    } else if (c === "/") {
      const name = content.slice(i + 1).match(/^[^\s<>()[\]{}/%]+/)?.[0] ?? "";
      stack.push({ t: "name", v: name });
      i += 1 + name.length;
    } else if (/[-0-9.]/.test(c) && /^-?\d/.test(content.slice(i, i + 2))) {
      const num = content.slice(i).match(/^-?\d*\.?\d+/)?.[0] ?? "0";
      stack.push({ t: "num", v: parseFloat(num) });
      i += num.length;
    } else if (/[A-Za-z'"*]/.test(c)) {
      const op = content.slice(i).match(/^[A-Za-z'"*]+/)?.[0] ?? "";
      i += op.length;
      if (op === "Tf") {
        const nameTok = stack.find((t) => t.t === "name");
        if (nameTok?.t === "name") currentFont = nameTok.v;
      } else if (op === "Tj" || op === "'" || op === '"') {
        if (op !== "Tj") out += "\n";
        const strTok = [...stack].reverse().find((t) => t.t === "str");
        if (strTok?.t === "str") out += decode(strTok.v);
      } else if (op === "TJ") {
        const arrTok = [...stack].reverse().find((t) => t.t === "arr");
        if (arrTok?.t === "arr") {
          for (const item of arrTok.v) {
            if (item.t === "str") out += decode(item.v);
            else if (item.t === "num" && item.v < -140) out += " ";
          }
        }
      } else if (op === "Td" || op === "TD") {
        const nums = stack.filter((t) => t.t === "num");
        const ty = nums[nums.length - 1]?.t === "num" ? (nums[nums.length - 1] as { v: number }).v : 0;
        if (Math.abs(ty) > 1) out += Math.abs(ty) > 20 ? "\n\n" : "\n";
      } else if (op === "T*") {
        out += "\n";
      } else if (op === "ET") {
        out += "\n";
      }
      stack.length = 0;
    } else {
      i++;
    }
  }
  return out;
}

/** Join extracted PDF lines into paragraphs. */
function pdfLinesToParagraphs(text: string): string[] {
  const paragraphs: string[] = [];
  let current = "";
  const flush = () => {
    const para = cleanText(current);
    if (para) paragraphs.push(para);
    current = "";
  };
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line) {
      flush();
      continue;
    }
    if (!current) current = line;
    else if (current.endsWith("-") && /^[a-z]/.test(line)) current = current.slice(0, -1) + line;
    else current += " " + line;
    // A line ending a sentence followed by a capitalised short line is
    // handled by blank-line breaks; keep accumulating otherwise.
  }
  flush();
  return paragraphs;
}

async function parsePdf(file: File, buf: Uint8Array): Promise<ParsedBook> {
  const head = latin1(buf.subarray(0, Math.min(buf.length, 2048)));
  if (!head.includes("%PDF")) throw new Error("这个文件不是有效的 PDF。");
  const fullText = latin1(buf);
  if (/\/Encrypt\b/.test(fullText.slice(Math.max(0, fullText.length - 200000)))) {
    throw new Error("这个 PDF 带密码/DRM 加密，无法导入。请先解除密码，或导入无保护的版本。");
  }
  const objects = parsePdfObjects(buf);

  // Font name -> ToUnicode CMap (via font objects and resource dicts).
  const cmapByObject = new Map<number, Map<number, string>>();
  for (const obj of objects.values()) {
    if (!obj.stream) continue;
    const decoded = await decodePdfStream(obj);
    if (!decoded) continue;
    const text = latin1(decoded.subarray(0, Math.min(decoded.length, 4096)));
    if (text.includes("begincmap")) {
      cmapByObject.set(obj.id, parseCMap(latin1(decoded)));
    }
  }
  const fontCMaps = new Map<string, Map<number, string>>();
  const fontObjectCMap = new Map<number, Map<number, string>>();
  for (const obj of objects.values()) {
    const toUnicode = obj.dict.match(/\/ToUnicode\s+(\d+)\s+\d+\s+R/)?.[1];
    if (toUnicode) {
      const cmap = cmapByObject.get(parseInt(toUnicode, 10));
      if (cmap) fontObjectCMap.set(obj.id, cmap);
    }
  }
  for (const obj of objects.values()) {
    for (const m of obj.dict.matchAll(/\/([A-Za-z0-9_+-]+)\s+(\d+)\s+\d+\s+R/g)) {
      const cmap = m[2] ? fontObjectCMap.get(parseInt(m[2], 10)) : undefined;
      if (m[1] && cmap && !fontCMaps.has(m[1])) fontCMaps.set(m[1], cmap);
    }
  }

  // Page order -> content stream ids.
  const pageContents: number[][] = [];
  for (const obj of objects.values()) {
    if (/\/Type\s*\/Page\b/.test(obj.dict) && !/\/Type\s*\/Pages\b/.test(obj.dict)) {
      const contents = obj.dict.match(/\/Contents\s+(\[[^\]]*\]|\d+\s+\d+\s+R)/)?.[1] ?? "";
      const ids = [...contents.matchAll(/(\d+)\s+\d+\s+R/g)].map((m) =>
        parseInt(m[1] ?? "0", 10),
      );
      if (ids.length) pageContents.push(ids);
    }
  }

  const pageTexts: string[] = [];
  const extractFrom = async (ids: number[]): Promise<string> => {
    let text = "";
    for (const id of ids) {
      const obj = objects.get(id);
      if (!obj) continue;
      const decoded = await decodePdfStream(obj);
      if (decoded) text += pdfContentText(latin1(decoded), fontCMaps);
    }
    return text;
  };
  if (pageContents.length > 0) {
    for (const ids of pageContents.slice(0, MAX_SECTIONS)) {
      pageTexts.push(await extractFrom(ids));
    }
  } else {
    for (const obj of objects.values()) {
      if (!obj.stream) continue;
      const decoded = await decodePdfStream(obj);
      if (!decoded) continue;
      const content = latin1(decoded);
      if (content.includes("BT") && (content.includes("Tj") || content.includes("TJ"))) {
        pageTexts.push(pdfContentText(content, fontCMaps));
      }
    }
  }

  const totalChars = pageTexts.reduce((n, t) => n + t.replace(/\s/g, "").length, 0);
  const titleMatch = fullText.match(/\/Title\s*\(([^)]*)\)/)?.[1];
  const authorMatch = fullText.match(/\/Author\s*\(([^)]*)\)/)?.[1];
  const title = cleanText(titleMatch ?? "") || stripExt(file.name);
  const author = cleanText(authorMatch ?? "");

  if (totalChars >= 80) {
    const sections: Section[] = [];
    pageTexts.forEach((text, idx) => {
      const paragraphs = pdfLinesToParagraphs(text);
      if (paragraphs.length) {
        sections.push({ heading: `第 ${idx + 1} 页`, paragraphs });
      }
    });
    return finalize({ title, author, sections, images: [] });
  }

  // Scanned PDF: fall back to embedded JPEG page images.
  const images: Blob[] = [];
  for (const obj of objects.values()) {
    if (!obj.stream || !/DCTDecode/.test(obj.dict)) continue;
    const width = parseInt(obj.dict.match(/\/Width\s+(\d+)/)?.[1] ?? "0", 10);
    if (width < 200) continue; // skip thumbnails / decorations
    images.push(new Blob([obj.stream as BlobPart], { type: "image/jpeg" }));
    if (images.length >= MAX_IMAGE_PAGES) break;
  }
  if (images.length > 0) {
    const sections: Section[] = images.map((_, idx) => ({
      heading: `第 ${idx + 1} 页`,
      paragraphs:
        idx === 0
          ? [
              "这本 PDF 是扫描版，没有可提取的文字层，已按页图片导入：可以翻页浏览，但点词查词和拆句对图片页不适用。",
              `[[img:${idx}]]`,
            ]
          : [`[[img:${idx}]]`],
    }));
    return finalize({ title, author, sections, images });
  }
  throw new Error(
    "这个 PDF 里没提取到文字层，也没有可用的页面图片（可能是扫描版用了特殊编码）。可以先用其他工具 OCR 或转成 EPUB/TXT 再导入。",
  );
}

// ---------------------------------------------------------------------------
// MOBI / AZW / AZW3 / PRC
// ---------------------------------------------------------------------------

function palmdocDecompress(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let i = 0;
  while (i < data.length) {
    const b = data[i] ?? 0;
    i++;
    if (b >= 1 && b <= 8) {
      for (let k = 0; k < b && i < data.length; k++) out.push(data[i++] ?? 0);
    } else if (b < 0x80) {
      out.push(b);
    } else if (b >= 0xc0) {
      out.push(0x20);
      out.push(b ^ 0x80);
    } else {
      const b2 = data[i] ?? 0;
      i++;
      const distance = ((b << 8) | b2) >> 3 & 0x7ff;
      const length = (b2 & 0x7) + 3;
      const start = out.length - distance;
      for (let k = 0; k < length; k++) {
        out.push(out[start + k] ?? 0x20);
      }
    }
  }
  return new Uint8Array(out);
}

function parseMobi(file: File, buf: Uint8Array): ParsedBook {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf.length < 78) throw new Error("这个 MOBI 文件已损坏。");
  const type = latin1(buf.subarray(60, 68));
  if (!type.startsWith("BOOKMOBI") && !type.startsWith("TEXtREAd")) {
    throw new Error("这个文件不是有效的 MOBI/AZW 电子书。");
  }
  const recordCount = view.getUint16(76);
  const offsets: number[] = [];
  for (let i = 0; i < recordCount; i++) {
    offsets.push(view.getUint32(78 + i * 8));
  }
  const record = (idx: number): Uint8Array => {
    const start = offsets[idx] ?? buf.length;
    const end = offsets[idx + 1] ?? buf.length;
    return buf.slice(start, end);
  };
  const rec0 = record(0);
  const r0 = new DataView(rec0.buffer, rec0.byteOffset, rec0.byteLength);
  const compression = r0.getUint16(0);
  const textRecordCount = r0.getUint16(8);
  const encryption = r0.getUint16(12);
  if (encryption !== 0) {
    throw new Error("这本 MOBI/AZW 带 DRM 保护，无法导入。请导入无 DRM 的版本，或先转成 EPUB。");
  }
  if (compression === 17480) {
    throw new Error("这本 MOBI 用了 HUFF/CDIC 压缩，暂时无法解析。可以用 Calibre 转成 EPUB 后再导入。");
  }
  if (compression !== 1 && compression !== 2) {
    throw new Error("这本 MOBI 用了不支持的压缩方式，无法解析。可以先转成 EPUB 再导入。");
  }
  const isMobi = latin1(rec0.subarray(16, 20)) === "MOBI";
  const encoding = isMobi ? r0.getUint32(16 + 12) : 1252;
  const decoder = new TextDecoder(encoding === 65001 ? "utf-8" : "windows-1252");
  let title = stripExt(file.name);
  let author = "";
  let extraFlags = 0;
  if (isMobi) {
    const nameOffset = r0.getUint32(16 + 68);
    const nameLength = r0.getUint32(16 + 72);
    if (nameOffset > 0 && nameOffset + nameLength <= rec0.length) {
      title = decoder.decode(rec0.subarray(nameOffset, nameOffset + nameLength)).trim() || title;
    }
    const headerLength = r0.getUint32(16 + 4);
    if (headerLength >= 228 && rec0.length >= 16 + 228) {
      extraFlags = r0.getUint16(16 + 226);
    }
    const exthFlags = headerLength >= 132 ? r0.getUint32(16 + 128) : 0;
    if (exthFlags & 0x40) {
      const exthStart = 16 + headerLength;
      if (latin1(rec0.subarray(exthStart, exthStart + 4)) === "EXTH") {
        const exthLength = r0.getUint32(exthStart + 4);
        const exthCount = r0.getUint32(exthStart + 8);
        let p = exthStart + 12;
        for (let n = 0; n < exthCount && p + 8 <= exthStart + exthLength; n++) {
          const recType = r0.getUint32(p);
          const recLength = r0.getUint32(p + 4);
          if (recLength < 8) break;
          const value = decoder.decode(rec0.subarray(p + 8, p + recLength)).trim();
          if (recType === 100 && value) author = value;
          if (recType === 503 && value) title = value;
          p += recLength;
        }
      }
    }
  }
  const trailingSize = (data: Uint8Array): number => {
    let flags = extraFlags >> 1;
    let size = 0;
    while (flags) {
      if (flags & 1) {
        // variable-width integer at the end of the record
        let value = 0;
        let shift = 0;
        for (let k = data.length - 1 - size; k >= 0 && k >= data.length - 4 - size; k--) {
          const byte = data[k] ?? 0;
          value |= (byte & 0x7f) << shift;
          shift += 7;
          if (byte & 0x80) break;
        }
        size += value;
      }
      flags >>= 1;
    }
    if (extraFlags & 1) {
      const last = data[data.length - 1 - size] ?? 0;
      size += (last & 0x3) + 1;
    }
    return Math.min(size, data.length);
  };
  const chunks: Uint8Array[] = [];
  for (let i = 1; i <= textRecordCount && i < recordCount; i++) {
    let data = record(i);
    const trail = trailingSize(data);
    if (trail > 0) data = data.subarray(0, data.length - trail);
    chunks.push(compression === 2 ? palmdocDecompress(data) : data);
  }
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const raw = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    raw.set(chunk, pos);
    pos += chunk.length;
  }
  const html = decoder
    .decode(raw)
    .replace(/<mbp:pagebreak[^>]*>/gi, "<hr/>")
    .replace(/<\/?(mbp|idx|a|font)[^>]*>/gi, (tag) =>
      /^<a[\s>]/i.test(tag) || /^<\/a>/i.test(tag) ? tag : "",
    );
  const sections = htmlToSections(html);
  if (sections.length === 0) {
    throw new Error("这本 MOBI/AZW 里没读到正文（KF8 结构可能不完整）。可以先用 Calibre 转成 EPUB 再导入。");
  }
  return finalize({ title, author, sections, images: [] });
}

// ---------------------------------------------------------------------------
// CBZ comic / ZIP dispatch / image resizing
// ---------------------------------------------------------------------------

async function resizeImage(blob: Blob): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(blob);
    const maxDim = 1600;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && blob.size < 1_500_000) return blob;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return blob;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const out = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.82),
    );
    return out ?? blob;
  } catch {
    return blob;
  }
}

const IMAGE_EXT = /\.(jpe?g|png|webp|gif)$/i;

async function parseImageZip(
  file: File,
  entries: Map<string, ZipEntry>,
): Promise<ParsedBook> {
  const imageEntries = [...entries.values()]
    .filter((e) => IMAGE_EXT.test(e.name) && !e.name.includes("__MACOSX"))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (imageEntries.length === 0) {
    throw new Error("这个压缩包里没有找到图片页。");
  }
  const images: Blob[] = [];
  for (const entry of imageEntries.slice(0, MAX_IMAGE_PAGES)) {
    const bytes = await entry.bytes();
    const type = /\.png$/i.test(entry.name)
      ? "image/png"
      : /\.webp$/i.test(entry.name)
        ? "image/webp"
        : /\.gif$/i.test(entry.name)
          ? "image/gif"
          : "image/jpeg";
    images.push(await resizeImage(new Blob([bytes as BlobPart], { type })));
  }
  const sections = images.map((_, idx) => ({
    heading: `第 ${idx + 1} 页`,
    paragraphs: [`[[img:${idx}]]`],
  }));
  return finalize({ title: stripExt(file.name), author: "", sections, images });
}

function stripExt(name: string): string {
  return name.replace(/\.[^.]+$/, "");
}

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------

export async function parseEbookFile(file: File): Promise<ParsedBook> {
  const lower = file.name.toLowerCase();
  const buf = new Uint8Array(await file.arrayBuffer());
  const magic = latin1(buf.subarray(0, 8));

  if (lower.endsWith(".epub")) return parseEpub(file, buf);
  if (lower.endsWith(".pdf")) return parsePdf(file, buf);
  if (/\.(mobi|azw|azw3|prc)$/.test(lower)) return parseMobi(file, buf);
  if (lower.endsWith(".fb2")) {
    return parseFb2Xml(file, new TextDecoder("utf-8").decode(buf));
  }
  if (lower.endsWith(".docx")) {
    if (magic.startsWith("\xd0\xcf\x11\xe0")) {
      throw new Error("这个 DOCX 已加密（或其实是旧版 .doc），无法导入。请先解除密码或另存为新版 DOCX。");
    }
    return parseDocx(file, buf);
  }
  if (lower.endsWith(".odt")) return parseOdt(file, buf);
  if (lower.endsWith(".rtf")) {
    return parseRtf(file, latin1(buf));
  }
  if (/\.(html|htm|xhtml)$/.test(lower)) {
    const html = new TextDecoder("utf-8").decode(buf);
    const title =
      html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() || stripExt(file.name);
    return finalize({ title, author: "", sections: htmlToSections(html), images: [] });
  }
  if (/\.(txt|md|markdown)$/.test(lower)) {
    const content = new TextDecoder("utf-8").decode(buf);
    return finalize({
      title: stripExt(file.name),
      author: "",
      sections: textToSections(content),
      images: [],
    });
  }
  if (lower.endsWith(".cbz")) {
    return parseImageZip(file, await unzip(buf));
  }
  if (lower.endsWith(".cbr")) {
    throw new Error("CBR 是 RAR 压缩的漫画，浏览器里无法解压。请先转成 CBZ（ZIP）再导入。");
  }
  if (lower.endsWith(".kfx")) {
    throw new Error("KFX 是 Kindle 的加密格式，无法导入。请用无 DRM 的 MOBI/AZW3 或 EPUB 版本。");
  }
  if (/\.(lit|djvu|chm|ibooks)$/.test(lower)) {
    throw new Error("这个格式暂时无法解析。可以用 Calibre 转成 EPUB 后再导入。");
  }
  if (lower.endsWith(".doc")) {
    throw new Error("旧版 .doc 无法直接解析。请另存为 DOCX，或转成 EPUB/TXT 后再导入。");
  }
  if (lower.endsWith(".zip") || lower.endsWith(".fb2.zip")) {
    const entries = await unzip(buf);
    const inner = findEntry(entries, (name) =>
      /\.(epub|fb2|docx|odt|html?|txt|md)$/i.test(name),
    );
    if (inner) {
      const innerBytes = await inner.bytes();
      const innerFile = new File([innerBytes as BlobPart], inner.name.split("/").pop() ?? inner.name);
      return parseEbookFile(innerFile);
    }
    return parseImageZip(file, entries);
  }
  // Sniff by magic when the extension is unknown.
  if (magic.startsWith("%PDF")) return parsePdf(file, buf);
  if (magic.startsWith("PK\x03\x04")) {
    const entries = await unzip(buf);
    if (entries.has("META-INF/container.xml")) return parseEpub(file, buf);
    if (entries.has("word/document.xml")) return parseDocx(file, buf);
    if (entries.has("content.xml")) return parseOdt(file, buf);
    return parseImageZip(file, entries);
  }
  throw new Error(
    `暂不支持这个文件格式。支持：${SUPPORTED_FORMATS}。其他格式可以先用 Calibre 转成 EPUB。`,
  );
}
