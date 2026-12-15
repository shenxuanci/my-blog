# 博客维护手册

本文记录博客文章、在线后台、Vercel API、Twikoo 评论和永久链接的现行维护方式。项目入口、命令和文档地图见根目录 [README](../readme.md)。

## 内容与配置

### 发布文章

优先通过 `/admin/` 发布或编辑文章。后台支持文章字段、封面与正文图片、草稿恢复和远端版本冲突提示，最终内容写入 `source/_posts/`。

手工发布时：

1. 在 `source/_posts/` 创建 `YYYY-MM-DD-slug.md`。
2. 填写 `title`、`date`、`categories` 与可选的 `index_img`。
3. 把图片放入 `source/images/`，正文使用 `/images/<filename>`。
4. 运行 `npm run build`，并检查文章页和永久链接。

后台选图后会立即提交图片资产；放弃文章不会自动删除已经上传的文件。上传接口校验 Base64 编码和文件头与扩展名的一致性，目标文件名包含北京时间秒级时间戳、原文件名 slug 和内容摘要，避免同秒同名的不同图片撞路径。相同内容只在相同用途和目录范围内复用；旧图片路径不迁移，也不跨用途清理。

### 后台编辑约束

- Word 粘贴按纯文本导入并转换为 Markdown 段落；Markdown 导入只规范化顶层普通正文的单换行。
- Markdown 导入只会剥掉能解析为 YAML、且至少包含一个已知文章元数据字段的开头 Front Matter；空块、无关字段、无效 YAML 与正文分隔线都原样保留。
- 导入后正文开头的第一个 `# H1` 会填进空标题框；标题框已有内容时，该 H1 原样留在正文里，不会被删除。
- API 的 `article.content` 始终表示正文；Front Matter 只在文件导入时识别一次。直接粘贴到正文框中的 `---` 块按正文保存，避免重复识别导致删段。保存和重新打开会保留代码缩进、行末空格。
- 当前标签页只保存一份 `sessionStorage` 会话草稿；保存、明确放弃或切换文章后清除，关闭标签页后不长期保留私人内容。
- 编辑旧文章时，服务端以原 Front Matter 为底稿，只更新后台受控字段；未知字段、额外分类、`old_id` 与 `twikooPath` 保持不变。
- Front Matter 的 YAML 锚点与引用在编辑受控字段时保持可解析；若更新后无法解析，服务端拒绝写入。单篇元数据无效时，列表仍显示该文章并禁用编辑，其他文章可照常管理。
- 编辑和删除必须提交打开文章时的 GitHub blob SHA；远端已经变化时返回 `409`，刷新后重新处理，不能覆盖新版本。
- GitHub 未返回完整、可解码的文件内容或目录清单时后台会报错，不会把异常响应当作空文件或空列表。超过 1 MiB 的文章仍显示在列表中，但禁用编辑；保存时按最终 Markdown 文件字节数检查相同上限，应在本地处理超大文章。
- 站点设置同时修改 `_config.yml` 与 `_config.fluid.yml` 时使用一个 Git commit；任一源文件版本过期都会拒绝整次更新。

### 修改站点内容

| 内容 | 维护入口 |
| --- | --- |
| 站点标题、副标题、首页标语、页脚、关于页简介、导航显示名 | `/admin/` 的“站点设置” |
| 域名、语言、构建目录 | `_config.yml` |
| 导航链接、图标、头像、背景图、主题开关 | `_config.fluid.yml` |
| 关于、友链、留言板正文 | `source/about/`、`source/friends/`、`source/guestbook/` |
| 分类默认封面 | `source/_data/category-covers.json` |

站点设置中的展示文本按纯文本保存。导航名和 YAML 文本字段的校验属于构建安全边界，不要绕过后台校验直接写入不受支持的引号、反斜杠、控制字符或换行结构。

## 永久链接与旧站兼容

- 文章 URL 使用 `/:year/:month/:day/:title/`；后台新文章写入显式 `permalink`，避免构建时区改变 URL。
- 主动修改日期时只更新永久链接的日期段并保留稳定 slug；普通编辑保留旧文章现有链接。
- 迁移文章的 `old_id` 与 `twikooPath` 维持旧链接和历史评论关联，不能随意删除或改写。
- 旧 `/articles.html#article_id` 链接由 `source/articles.html` 跳转到新地址。

迁移过程和已退役工具见 [Hexo 迁移记录](archive/2026-06-18-hexo-fluid-migration.md)。

## 在线后台与 API

### 环境变量

| 变量 | 用途 |
| --- | --- |
| `ADMIN_TOKEN` | 后台登录口令和会话签名 |
| `TWIKOO_ADMIN_PASSWORD` | 独立的 Twikoo 管理口令，仅供服务端代理使用 |
| `GITHUB_TOKEN` | GitHub contents 写权限 |
| `GITHUB_OWNER` | 目标仓库 owner；可由部署环境推导 |
| `GITHUB_REPO` | 目标仓库名；可由部署环境推导 |
| `GITHUB_BRANCH` | 写入分支，默认 `main` |

凭证只能配置在 Vercel 环境变量中。`ADMIN_TOKEN` 登录成功后从页面内存清除，不写 `localStorage`；会话 Cookie 为 `HttpOnly + Secure + SameSite=Strict`，有效期 8 小时，作用域限定在 `/api`。

### 接口职责

- `api/adminSession.js`：建立、探测和退出后台会话。
- `api/adminArticles.js`：读取、发布、编辑和删除文章。
- `api/adminSettings.js`：读取和更新站点设置。
- `api/adminUpload.js`：校验并上传图片。
- `api/adminComments.js`：代理 Twikoo 评论管理。
- `api/newsState.js`：只读查询日报反馈、收藏、稍后读和漏读，写回已关闭。

`api/vocab.js` 已删除；单词本历史数据只为恢复能力保留，不存在可写端点。

浏览器后台使用 `scope=admin` 的签名会话；脚本或 CLI 可以使用 `Authorization: Bearer <ADMIN_TOKEN>`。两条认证路径校验同一个口令并共享失败计数。日报个人状态写入已停用。

所有 JSON 接口先检查请求体大小和 JSON 结构，响应带 `Cache-Control: no-store`。后台和日报 CSP、URL 校验、HTML 转义以及 `Object.hasOwn` 白名单检查属于纵深防御，修改相关代码时必须保留并运行 API 回归。

### 登录与部署检查

登录仅在会话接口明确返回 401 和 Unauthorized 时提示口令错误。429 按 Retry-After 等待，服务故障先查部署和生产环境配置。静态预览不提供登录 API。保留八小时会话和单实例登录限流，不保证多个实例共享计数。

博客和评论服务的生产凭据仅用于 Production。博客无需连接 MongoDB。环境范围调整后核查新部署，旧部署另行核查。GitHub Actions 默认只读，main 禁止强推和删除，保留后台直接发布。

公开页由 `scripts/public-vendor.js` 按锁文件生成本地主题资源。升级依赖时核对 Fluid 路径、许可证和实际构建结果。Bootstrap 4 已停止支持，跨大版本迁移需单独验证。公开页强制限制对象、基址和嵌入来源，脚本元素允许同源、内联及 Turnstile，禁用内联事件属性。其余完整 CSP 仍作为 Report-Only 候选，未配置报告收集。发布前在隔离预览检查文章、留言板、搜索、复制和 Turnstile。后台和日报沿用各自的强制策略。

## Twikoo 评论

- Twikoo 后端固定为 `https://twikoo.aoiblog.top`；文章页与留言板共用同一后端。
- `_config.fluid.yml` 必须同时启用 `post.comments.enable`、设置 `post.comments.type: twikoo` 并配置 `twikoo.envId`。
- `scripts/twikoo-path.js` 覆盖 Fluid 评论注入点，评论 path 取 `page.twikooPath || url_for(page.path)`；不要在主题配置中写字面量 `twikoo.path`。
- 留言板使用 `comment: true` 和 `twikooPath: "/"`。Fluid 在构建期读取的是单数 `comment`。
- 页面只保留 Fluid 注入的一个评论容器，不要恢复旧正文中的 legacy 评论块。

后台评论管理只向浏览器返回脱敏字段，关键词搜索只覆盖昵称、正文、公开网站和评论 path。隐藏是可恢复状态；永久删除顶层评论前会检查回复，但检查与删除不是事务，有讨论内容时优先隐藏。

评论代理固定连接上述 Twikoo 主机、拒绝重定向并限制总超时。Twikoo 管理令牌等同管理凭据，不得输出摘要或明文。隐藏或恢复返回异常时先刷新检查实际状态。Vercel 版返回 MongoDB UpdateResult，代理要求已确认且匹配、修改各一条，也兼容数字 1。

### 评论防护部署

1. 先在受控存储中备份 MongoDB 评论和配置、保存两项目上一个部署版本，在隔离库验证恢复、评论数和回复关系。预览环境不得接入生产写入凭据。验证失败时停止切换。
2. 当前候选服务使用独立私有仓库 `shenxuanci/aoiblog-twikoo` 的 1.7.24 版本，博客客户端仍为 1.7.4。按候选仓库 README 使用 Node 24 验证，不叠加旧版补丁。数据库运行账号仅授权指定集群的评论库，避免跨库权限。先核实部署出口能否稳定加入允许列表，再收紧网络。博客项目不需要 MongoDB 连接串。
3. 在该服务的 MongoDB 库执行 `db.comment_rate.createIndex({expiresAt:1},{expireAfterSeconds:0})`。每个通过验证的 IP 使用三个原子占位，每个占位 60 秒，键为 HMAC 摘要。验证后写入失败也占用一次。保留原有全站总量限制。
4. Cloudflare 创建 Managed 小组件，仅允许 `aoiblog.top`。在独立评论项目的 Production 环境以 Secret 保存 `TURNSTILE_SITE_KEY` 和 `TURNSTILE_SECRET_KEY`。服务端固定使用 Turnstile，仅公开站点公钥。检查部署日志中的 Comment production preflight passed。验证服务端能读取 Vercel 可信 IP 头和正式 Origin。隔离测试使用模拟 Siteverify 和独立密钥，不能把测试密钥用在生产。
5. 公开页面只挂载访客评论和页脚。移除齿轮不改变独立服务的接口权限。进入博客后台「评论管理 → 评论防护」，按行编辑待审词。「添加推广样本词」仅将 `host.mw` 和推广长句追加到草稿。点击保存后回读确认，删除词条也需保存。原生匹配正文和昵称，独立服务将同一词表用于主页，并从公开查询排除隐藏记录。不要开启全量人工审核或把这些规则写入 BLOCKED_WORDS。
6. 受控切换时将 Twikoo 管理密码轮换成独立随机值，同步配置博客生产环境 `TWIKOO_ADMIN_PASSWORD`，保留博客 `ADMIN_TOKEN`。单独轮换博客口令会使旧会话失效。先确认服务端验证配置就绪，再发布博客。两边协调切换期间可能短暂无法投稿或审核。博客客户端由 Hexo 从锁定的 npm 包构建。升级时复核验证码加载、失败重试和草稿保留。
7. 验收匿名发言、回复、技术链接直发、广告隐藏与恢复、第四次限流、验证失败保留输入、预览只读和历史评论路径。主域名必须直接提供页面，不能重定向到 www。www 和固定生产别名公开页面 GET/HEAD 由 middleware.js 返回 307。故障时将两项目回滚到已验证的兼容部署，保留独立口令，禁止恢复旧共用口令。不能确保验证有效时先暂停写入。

后台通过 `/api/adminComments?view=protection` 读取防护摘要。PATCH 只接受原词表 previous 和目标词表 words，服务端仅写 FORBIDDEN_WORDS。发现旧值冲突时重新加载再编辑。候选服务只返回词表和防护布尔值，写入时再次校验原词表，并以原值为数据库更新条件。旧服务不保证原子比较写入。Turnstile 配置齐全、服务端返回策略版本均不能证明运行效果，仍需隔离验证。不要把原始管理配置返回浏览器。

后台登录失败计数只在当前实例内有效。[Vercel WAF](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting#response-conditions) 的 Hobby 套餐不支持仅统计 401 响应，保留应用层 15 分钟限制，避免把正常登录计入失败次数。

## 前端维护入口

- 文章阅读交互：`source/js/aoiblog-home.js`、`source/css/aoiblog-post.css` 与 `source/css/aoiblog-home.css`。
- 首页文章卡片：`source/css/aoiblog-home.css`。
- 站内搜索：Fluid `local_search` 配置与主题生成的搜索索引。
- TOC：Fluid 主题配置和文章标题层级；移动端交互由文章阅读回归覆盖。
- 后台页面：`source/admin/index.html`。
- 评论注入：`scripts/twikoo-path.js`。

修改后台页的内联脚本或样式时，须按 HTML 解析后的 LF 换行计算 SHA-256/Base64，并同步更新 `vercel.json` 中 `/admin` 与 `/admin/(.*)` 两条 CSP；`npm run test:news` 会校验哈希，否则部署后的后台资源会被拦截。

UI 调整只改样式和交互时，不要顺带修改现有展示文案。

## 验证

| 改动 | 验证 |
| --- | --- |
| 文章阅读页、博客脚本或样式 | `npm run test:post` 与 `npm run test:news` |
| 后台页面 | `npm run test:post` 与 `npm run test:news` |
| `api/` | `npm run test:news` |
| 评论注入脚本 | `npm run test:post` |
| 配置、依赖或完整交付 | `npm run build` |

验证后确认文章页、`/admin/`、评论区和永久链接仍能加载；检查 `git status --short`，清理测试或预览产生的临时文件。
