# Lexlume 阅光 · 独立网页版（朋友试用）

不依赖 Muse 的独立版本：静态前端 + Cloudflare Pages Functions 代理
DeepSeek API。朋友用手机/iPad/电脑浏览器打开网址即可试用，无需账号。
生词本、书架、进度都存在各自浏览器本地（localStorage），不上传。

## 功能

- 每日推荐：内置免费长文池（Aeon / Knowable / Hakai / SAPIENS 等，
  `src/pool.ts`，改这个文件即可换一批），按日期轮换、按兴趣挑 4 篇
  + 1 篇跳出阅读圈；点「开始阅读」由服务端抓取全文在站内读，
  抓不到时给原文链接。
- 点词查义（语境义+音标+例句+搭配）、拆长难句、段落翻译：
  走 `/api/ai` 模板化代理，DeepSeek `deepseek-flash`。
- 生词本：行内小释义、短语收藏、词状态三档（生/学/熟）、
  间隔复习、复习短文+挖空、生词电台（设备语音）、Anki TSV 导出。
- 划线笔记导出 Obsidian Markdown。
- 多格式电子书导入（浏览器本地解析）：EPUB、PDF、MOBI/AZW3、FB2、
  DOCX、ODT、RTF、HTML、TXT、Markdown、CBZ、ZIP；DRM 文件明确提示。
  注意：漫画/扫描版页面图片存在浏览器本地，空间约 5MB，大部头漫画
  可能存不下（会明确报错），文字书不受影响。
- 设置页 AI 用量面板：真实 token 用量（接口回传）+ 成本折算。

## 防滥用（你的 key，你的钱）

- API key 只存在 Cloudflare 密钥 `DEEPSEEK_API_KEY`，不进代码/仓库。
- 模板化动作：客户端只能选查词/拆句/译段/复习短文并填字段，
  模型与提示词服务端固定，不能当免费聊天接口刷。
- 每 IP 每日限额：查词 100、拆句 30、译段 30、复习短文 3、
  全文抓取 20。绑了 KV（`RATE_KV`）时跨节点准确计数；
  没绑时按单节点内存计数（小规模试用够用）。
- 可选邀请码：设置密钥 `INVITE_CODE` 后，只有带邀请码的朋友
  能用 AI/抓取功能（首次使用时页面会弹窗索要，存本地）。
  不设置则任何人打开都能用——公开分享前建议设置。
- 输入长度上限、输出 token 上限、抓取接口 SSRF 防护（禁内网地址）。

## 成本估算（2026-12-31 DeepSeek 公开价）

`deepseek-flash`：高峰（工作日北京时间 9–12、14–18 点）
输入 ¥2 / 输出 ¥8 每百万 token，非高峰半价。
按实测单次用量（查词约 160/140、拆句约 170/320、译段约 150/110、
复习短文约 260/1400 token）估算：

- 一位朋友每天读 1 篇、查词 20 次、拆句 5 次、译段 3 次：
  约 ¥0.04–0.08/天，**每月约 ¥1–2**。
- 10 位朋友活跃试用一个月：约 ¥10–20。
- 极端情况（有人把限额刷满）：单 IP 每天上限约 ¥0.5；
  邀请码 + 限额双保险下可控。
- Cloudflare Pages 免费额度对试用规模足够（静态托管+Functions）。

## 部署（Cloudflare Pages，免费）

1. 把本仓库推到 GitHub（新建仓库，如 `seablue1985/lexlume-web`）。
2. 注册/登录 Cloudflare → Workers & Pages → Create → Pages →
   Connect to Git，选这个仓库。
3. 构建设置：Framework preset 选 Vite（或手动填）
   Build command `npm run build`，Output directory `dist`。
4. Settings → Environment variables（Production）添加密钥：
   - `DEEPSEEK_API_KEY`：你的 DeepSeek API key（必填，选 Encrypt）。
   - `INVITE_CODE`：邀请码（强烈建议，如一串你定的口令）。
   - `DEEPSEEK_MODEL`：可选，默认 `deepseek-flash`。
5. （可选）创建 KV namespace 并以 `RATE_KV` 绑定到 Pages 项目，
   让限额计数准确。
6. Deploy。拿到 `https://<项目名>.pages.dev` 网址，
   把网址 + 邀请码发给朋友。
7. 之后每次 push 到 GitHub，Cloudflare 自动重新部署。

DeepSeek key 获取：platform.deepseek.com 注册（个人实名即可）→
API keys → 创建，充值少量金额（如 ¥20）即可试用很久。

## 轮换 / 吊销 key

- 怀疑泄露或想停用：DeepSeek 平台删除该 key（立即失效），
  或在 Cloudflare 改 `DEEPSEEK_API_KEY` 为新 key 后重新部署。
- 暂停试用：删掉 Cloudflare 里的 `DEEPSEEK_API_KEY`，
  AI 功能会提示未配置，阅读/生词本等本地功能不受影响。
- 换邀请码：改 `INVITE_CODE` 重新部署，旧码立即失效。

## 本地开发

```bash
npm install
npm run dev          # 前端（AI 接口需另起 wrangler）
npm test             # 代理逻辑单元测试（mock，无需真 key）
npm run build        # 生产构建到 dist/
cp .env.example .dev.vars   # 填入本地测试 key（勿提交）
npx wrangler pages dev dist # 本地跑 Functions + 静态站
```

## 与 Muse 版的差异

- 推荐来自内置池轮换（非每日联网策展）；全文抓取是简易正文提取，
  个别站点可能抓不全，给原文链接兜底。
- 数据在浏览器本地：换设备/清缓存会丢生词本；无多端同步。
- 漫画/扫描 PDF 图片受 localStorage 约 5MB 限制。
- 无账号体系；邀请码是唯一的访问门槛。
