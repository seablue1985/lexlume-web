# Lexlume 阅光 · 独立网页版（朋友试用）

不依赖 Muse 的独立版本：静态前端 + Cloudflare Pages Functions，
AI 走免费额度优先的三级链（见下）。朋友用手机/iPad/电脑浏览器打开
网址即可试用，无需账号，试用期 AI 支出为 0。
生词本、书架、进度都存在各自浏览器本地（localStorage），不上传。

## 功能

- 每日推荐：内置免费长文池（Aeon / Knowable / Hakai / SAPIENS 等，
  `src/pool.ts`，改这个文件即可换一批），按日期轮换、按兴趣挑 4 篇
  + 1 篇跳出阅读圈；点「开始阅读」由服务端抓取全文在站内读，
  抓不到时给原文链接。
- 点词查义（语境义+音标+例句+搭配）、拆长难句、段落翻译：
  走 `/api/ai` 模板化代理，免费额度优先（见「AI 供应商链」）。
- 生词本：行内小释义、短语收藏、词状态三档（生/学/熟）、
  间隔复习、复习短文+挖空、生词电台（设备语音）、Anki TSV 导出。
- 划线笔记导出 Obsidian Markdown。
- 多格式电子书导入（浏览器本地解析）：EPUB、PDF、MOBI/AZW3、FB2、
  DOCX、ODT、RTF、HTML、TXT、Markdown、CBZ、ZIP；DRM 文件明确提示。
  注意：漫画/扫描版页面图片存在浏览器本地，空间约 5MB，大部头漫画
  可能存不下（会明确报错），文字书不受影响。
- 设置页 AI 用量面板：真实 token 用量（接口回传）+ 成本折算。

## AI 供应商链（免费优先，服务端自动切换）

1. **Cloudflare Workers AI（主用，无需 key）**：Pages Functions 绑定
   `env.AI`，模型 `@cf/zai-org/glm-4.7-flash`（2026-12-31 核 Cloudflare
   官方文档）。免费 10,000 Neurons/天（UTC 午夜重置），超额报错不扣费；
   查词约 25 Neurons/次，100 次/天约用四分之一。个人账号、无需绑卡。
   （备选 `@cf/qwen/qwen3-30b-a3b-fp8` 在官方停用名单上，未采用。）
2. **智谱 glm-4.7-flash（免费备用）**：官方免费档，端点
   `https://open.bigmodel.cn/api/paas/v4`，需密钥 `ZHIPU_API_KEY`
   （open.bigmodel.cn 个人实名免费创建标准 API Key，勿用 Coding Plan
   套餐 key）。Workers AI 报错/额度用完时自动切换。
3. **DeepSeek（可选付费兜底）**：仅当设置 `DEEPSEEK_API_KEY` 时启用，
   模型默认 `deepseek-flash`。不设置就永远不会产生付费调用。

模型可用 `WORKERS_AI_MODEL` / `ZHIPU_MODEL` / `DEEPSEEK_MODEL`
环境变量覆盖。供应商与模型只在服务端决定，客户端无法指定。

## 防滥用（免费额度也要防刷）

- 备用 key 只存在 Cloudflare 密钥（`ZHIPU_API_KEY` 等），不进代码/仓库；主用 Workers AI 连 key 都没有。
- 模板化动作：客户端只能选查词/拆句/译段/复习短文并填字段，
  模型与提示词服务端固定，不能当免费聊天接口刷。
- 每 IP 每日限额：查词 100、拆句 30、译段 30、复习短文 3、
  全文抓取 20。绑了 KV（`RATE_KV`）时跨节点准确计数；
  没绑时按单节点内存计数（小规模试用够用）。
- 可选邀请码：设置密钥 `INVITE_CODE` 后，只有带邀请码的朋友
  能用 AI/抓取功能（首次使用时页面会弹窗索要，存本地）。
  不设置则任何人打开都能用——公开分享前建议设置。
- 输入长度上限、输出 token 上限、抓取接口 SSRF 防护（禁内网地址）。

## 成本估算（免费额度，2026-12-31 核查）

- Workers AI：10,000 Neurons/天免费。按查词约 25 Neurons/次、
  拆句/译段更高估算，几位朋友每天各读 1 篇在免费额度内；
  超额只是报错并自动切智谱免费档，不会扣费（不绑卡更不会）。
- 智谱 glm-4.7-flash：官方免费档（输入/输出免费），有并发限制，
  朋友试用规模足够。
- DeepSeek 兜底（可选）：`deepseek-flash` 高峰输入 ¥2 / 输出 ¥8
  每百万 token、非高峰半价；一位朋友活跃一天约 ¥0.04–0.08。
  不设置 key 则零支出。
- Cloudflare Pages 免费额度对试用规模足够（静态托管+Functions）。

## 部署（Cloudflare Pages，免费，无需充值）

1. 把本仓库推到 GitHub（新建仓库，如 `seablue1985/lexlume-web`）。
2. 注册/登录 Cloudflare（个人账号即可，不用绑卡）→ Workers & Pages →
   Create → Pages → Connect to Git，选这个仓库。
3. 构建设置：Framework preset 选 Vite（或手动填）
   Build command `npm run build`，Output directory `dist`。
4. 绑定 Workers AI：仓库 `wrangler.toml` 已声明 `[ai] binding = "AI"`，
   Git 部署会自动带上；若部署后 AI 提示未配置，去 Pages 项目
   Settings → Bindings → Add → Workers AI，Variable name 填 `AI`，
   然后重新部署。**这一步做完 AI 就能用了，不需要任何 API key。**
5. Settings → Environment variables（Production）按需添加：
   - `INVITE_CODE`：邀请码（强烈建议，如一串你定的口令，选 Encrypt）。
   - `ZHIPU_API_KEY`：可选免费备用。open.bigmodel.cn 个人实名注册 →
     API Keys → 创建标准 key（免费模型 glm-4.7-flash，无需充值）。
   - `DEEPSEEK_API_KEY`：可选付费兜底，不填则永不付费。
6. （可选）创建 KV namespace 并以 `RATE_KV` 绑定到 Pages 项目，
   让限额计数准确。
7. Deploy。拿到 `https://<项目名>.pages.dev` 网址，
   把网址 + 邀请码发给朋友。
8. 之后每次 push 到 GitHub，Cloudflare 自动重新部署。

## 轮换 / 吊销 key

- 主用 Workers AI 没有 key；暂停 AI：删掉 Pages 项目的 AI 绑定，
  或改邀请码。阅读/生词本等本地功能不受影响。
- 智谱/DeepSeek 备用 key 怀疑泄露：在各自平台删除该 key（立即失效），
  或在 Cloudflare 改密钥为新 key 后重新部署。
- 换邀请码：改 `INVITE_CODE` 重新部署，旧码立即失效。

## 本地开发

```bash
npm install
npm run dev          # 前端（AI 接口需另起 wrangler）
npm test             # 代理逻辑单元测试（mock，无需真 key）
npm run build        # 生产构建到 dist/
cp .env.example .dev.vars   # 可选：填备用 key（勿提交）；主用 Workers AI 无需 key
npx wrangler pages dev dist --ai AI # 本地跑 Functions + Workers AI 绑定
```

## 与 Muse 版的差异

- 推荐来自内置池轮换（非每日联网策展）；全文抓取是简易正文提取，
  个别站点可能抓不全，给原文链接兜底。
- 数据在浏览器本地：换设备/清缓存会丢生词本；无多端同步。
- 漫画/扫描 PDF 图片受 localStorage 约 5MB 限制。
- 无账号体系；邀请码是唯一的访问门槛。
