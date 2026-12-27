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
- 提交文章时 `article.title` 和 `article.content` 必须是字符串。省略正文返回 `400`，传入空字符串表示空正文。Front Matter 只在文件导入时识别一次。直接粘贴的 `---` 块按正文保存，保留代码缩进和行末空格。
- 当前标签页只保存一份 `sessionStorage` 会话草稿。保存得到确认后清除已提交的草稿，等待期间继续输入的内容按新版本保留。切换文章后，上一份文章尚未完成的操作不能覆盖当前编辑器。
- 编辑旧文章时，服务端以原 Front Matter 为底稿，只更新后台受控字段；未知字段、额外分类、`old_id` 与 `twikooPath` 保持不变。
- Front Matter 的 YAML 锚点与引用在编辑受控字段时保持可解析；若更新后无法解析，服务端拒绝写入。单篇元数据无效时，列表仍显示该文章并禁用编辑，其他文章可照常管理。
- 编辑和删除必须提交打开文章时的 GitHub blob SHA；远端已经变化时返回 `409`，刷新后重新处理，不能覆盖新版本。
- GitHub 返回的文件内容缺失、无法解码或目录清单不是数组时，后台会报错。超过 1 MiB 的文章仍显示在列表中，但禁用编辑。保存时按最终 Markdown 文件字节数检查相同上限，应在本地处理超大文章。
- 站点设置同时修改 `_config.yml` 与 `_config.fluid.yml` 时使用一个 Git commit。`GET /api/adminSettings` 和成功保存返回的 `data.version` 对应两份完整配置。浏览器提交时在 JSON 顶层同时传入 `version` 与 `settings`。缺少版本或版本过期会返回 `409`，先复制修改，再重新读取并核对。旧版 Bearer 脚本可省略版本，建议同样传入以检测并发编辑。
- 写入回执不完整或网络中断时，先刷新并核对 GitHub 的文件及版本，避免重复提交。

### 修改站点内容

| 内容 | 维护入口 |
| --- | --- |
| 站点标题、副标题、首页标语、页脚、关于页简介及首页、归档、分类、关于、友链、留言的导航名称 | `/admin/` 的“站点设置” |
| 域名、语言、构建目录 | `_config.yml` |
| 更新日志的导航名称、导航链接、图标、头像、背景图、主题开关 | `_config.fluid.yml` |
| 关于、友链、留言板正文 | `source/about/`、`source/friends/`、`source/guestbook/` |
| 分类默认封面 | `source/_data/category-covers.json` |

站点设置中的展示文本按纯文本保存。导航名和 YAML 文本字段的校验属于构建安全边界，不要绕过后台校验直接写入不受支持的引号、反斜杠、控制字符或换行结构。

## 更新日志

**只收录访客能直接感知的变化。** 新增、补录或恢复旧草稿时，由维护者逐条判断，系统不会自动过滤。比如，修复不同文章的评论混在一起的问题可以收录，后台审核工具、编辑器草稿恢复和部署配置调整不收录。同日有多项改动时，只写访客可见的部分。若没有符合条件的条目，省略该日期。

在 `/admin/` 选择「更新日志」，默认打开北京时间当天。每条选择新增、优化或修复，填写单行纯文本。调整顺序后预览，改动后须重新预览。**发布会替换该日全部条目**，删除整日经确认后直接提交。

- 草稿按日期保存在当前浏览器的 `localStorage`，退出登录后仍保留。共享设备上请主动放弃草稿。若提示未保存或其他标签页已修改，先复制当前内容，再刷新核对。
- 遇到版本冲突或无法确认提交结果，先刷新并核对远端当天内容。清理公开日志不会清除浏览器里的旧草稿。若只需保留远端内容，取消恢复，核对后再放弃草稿。若草稿中仍有需要发布的变化，逐条合并并重新预览，避免把已移除的后台条目或整日记录重新发布。
- 提交成功后等待 Vercel 部署，在 `/changelog/` 核对日期、条目顺序和年份跳转。公开页由 `scripts/changelog.js` 静态生成，不进入文章归档，不加载评论区。

### 数据与接口

`/api/adminChangelog` 仅读写 `source/_data/changelog.json`。文件按 `YYYY-MM-DD` 映射到非空条目数组，每条包含 `type` 和 `text`。后台预览和构建共用 `source/admin/changelog-view.js`，API 也使用其中的校验函数。

| 方法 | 请求与结果 |
| --- | --- |
| GET | 返回 `data.days` 和整份文件的 `data.sha` |
| POST | 提交 `date`、`entries` 和 `sha`，新增或替换当日记录 |
| DELETE | 提交 `date` 和 `sha`，删除当日记录 |

写入成功返回最新数据和 SHA。其他日期的修改也会改变文件 SHA，旧版本写入返回 HTTP 409。

## 永久链接与旧站兼容

- 文章 URL 使用 `/:year/:month/:day/:title/`；后台新文章写入显式 `permalink`，避免构建时区改变 URL。
- 主动修改日期时只更新永久链接的日期段并保留稳定 slug；普通编辑保留旧文章现有链接。
- 迁移文章的 `old_id` 与 `twikooPath` 维持旧链接和历史评论关联，不能随意删除或改写。
- `scripts/post-aliases.js` 按已生成的文章路由输出 `/js/post-links.js`，供 `/articles.html#article_id` 和后台评论定位。旧 ID 必须唯一。
- UTC 构建时，无显式永久链接的旧文章可能比文件名日期早一天。构建脚本只为缺失的同名文件日期路径生成静态跳转页，保留查询参数和评论锚点。不要批量修改旧文章或切换全站时区，原因见 [ADR 0011](adr/0011-admin-published-posts-pin-permalink.md)。修改跳转后分别按 UTC 和上海时区构建，核对跳转目标、站点地图与评论路径。

迁移过程和已退役工具见 [Hexo 迁移记录](archive/2026-06-18-hexo-fluid-migration.md)。

## 在线后台与 API

### 环境变量

| 变量 | 用途 |
| --- | --- |
| `ADMIN_TOKEN` | 后台登录口令和会话签名 |
| `TWIKOO_ADMIN_PASSWORD` | 独立的 Twikoo 管理口令，仅供服务端代理使用 |
| `GITHUB_TOKEN` | GitHub contents 写权限 |
| `GITHUB_OWNER` | 目标仓库所有者，缺省时读取 `GITHUB_REPOSITORY_OWNER` |
| `GITHUB_REPO` | 目标仓库名，缺省时读取 `GITHUB_REPOSITORY` 中 `owner/repo` 的第二段 |
| `GITHUB_BRANCH` | 写入分支，默认 `main` |

凭证只能配置在 Vercel 环境变量中。登录时页面清空口令输入框，不把口令写入 `localStorage`。会话 Cookie 为 `HttpOnly + Secure + SameSite=Strict`，有效期 8 小时，作用域限定在 `/api`。

### 接口职责

- `api/adminSession.js`：建立、探测和退出后台会话。
- `api/adminArticles.js`：读取、发布、编辑和删除文章。
- `api/adminChangelog.js`：按日期维护[更新日志](#更新日志)。
- `api/adminSettings.js`：读取和更新站点设置。
- `api/adminUpload.js`：校验并上传图片。
- `api/adminComments.js`：代理 Twikoo 评论管理。

日报与单词本均不再提供线上接口。归档位置和验证方式见[日报维护手册](news-maintenance.md)。

浏览器后台只接受 `scope=admin` 的签名会话，探测成功后才显示后台。脚本或 CLI 可用 `Authorization: Bearer <ADMIN_TOKEN>` 调用业务接口。请求带有 `Authorization` 时不会回退到 Cookie。两条认证路径共享实例内的口令失败计数。退出失败时应检查提示并重试，确认退出后再离开共享设备。

所有 JSON 接口先检查请求体大小和 JSON 结构，响应带 `Cache-Control: no-store`。后台 CSP、URL 校验、HTML 转义以及 `Object.hasOwn` 白名单检查属于纵深防御，修改相关代码时必须保留并运行 API 回归。

### 登录与部署检查

登录仅在会话接口明确返回 401 和 Unauthorized 时提示口令错误。429 按 Retry-After 等待，服务故障先查部署和生产环境配置。静态预览不提供登录 API。保留八小时会话和单实例登录限流，不保证多个实例共享计数。

博客和评论服务的生产凭据仅用于 Production。博客无需连接 MongoDB。环境范围调整后核查新部署，旧部署另行核查。GitHub Actions 默认只读，main 禁止强推和删除，保留后台直接发布。

公开页由 `scripts/public-vendor.js` 按锁文件生成本地主题资源。升级依赖时核对 Fluid 路径、许可证和实际构建结果。Bootstrap 4 已停止支持，跨大版本迁移需单独验证。公开页禁用对象和内联事件属性，基址和表单提交限同源，仅允许同源页面嵌入博客。脚本元素允许同源、内联及 Turnstile。包括 `frame-src` 在内的完整 CSP 仍为 Report-Only，未配置报告收集。发布前在隔离预览检查文章、留言板、搜索、复制和 Turnstile。后台使用独立的强制策略。

在 Node.js 24 下，`package.json` 的 `overrides` 为 Hexo 的间接依赖指定修复版本，涉及 `domutils` 和 `parse5` 跨主版本升级。调整时运行 `npm ci`、`npm audit` 和完整回归，比较文章正文、搜索索引、订阅及站点地图。上游兼容版本通过验证后再移除对应覆盖。

## Twikoo 评论

- Twikoo 后端固定为 `https://twikoo.aoiblog.top`；文章页与留言板共用同一后端。
- `_config.fluid.yml` 必须同时启用 `post.comments.enable`、设置 `post.comments.type: twikoo` 并配置 `twikoo.envId`。
- `scripts/twikoo-path.js` 覆盖 Fluid 评论注入点，评论 path 取 `page.twikooPath || url_for(page.path)`；不要在主题配置中写字面量 `twikoo.path`。
- 留言板使用 `comment: true` 和 `twikooPath: "/"`。Fluid 在构建期读取的是单数 `comment`。
- 页面只保留 Fluid 注入的一个评论容器，不要恢复旧正文中的 legacy 评论块。
- `tools/twikoo-client.js` 在构建时适配固定版本的访客客户端。评论配置或列表读取失败时，评论区的刷新按钮会重新加载配置和列表。升级时在隔离预览中分别模拟两种失败，确认恢复后可重试且输入内容仍在。

后台评论管理只向浏览器返回脱敏字段，关键词搜索只覆盖昵称、正文、公开网站和评论 path。隐藏是可恢复状态；永久删除顶层评论前会检查回复，但检查与删除不是事务，有讨论内容时优先隐藏。

评论代理固定连接上述 Twikoo 主机并拒绝重定向。单次请求含响应体限时 8 秒，分页读取共用 8 秒，写入和回读分别计时。Twikoo 管理令牌不得输出摘要或明文。隐藏或恢复要求 MongoDB UpdateResult 已确认且匹配、修改各一条，也兼容数字 1。删除仅在 `deleted === 1` 时确认成功。结果不明时先刷新核对。

### 评论防护部署

2026-12-15 核对的生产分工如下。两个仓库的 `main` 分别触发各自的 Vercel 部署。

| 项目 | 入口与职责 |
| --- | --- |
| `my-blog` | `https://aoiblog.top` 直接提供页面。Hexo 构建 Twikoo 1.7.4 访客客户端。只有博客后台提供审核入口。 |
| `aoiblog-twikoo` | `https://twikoo.aoiblog.top` 运行独立的 1.7.24 服务。生产变量、数据库权限、预检和回滚见私有仓库的 README。 |
| `my-twikoo` | 旧项目已暂停，仅保留回滚资料。不要恢复旧凭据或与新服务同时开放写入。 |

`middleware.js` 将 `www.aoiblog.top` 和 `my-blog-sable-omega.vercel.app` 的公开页面 GET/HEAD 临时重定向到主域名，保留路径和查询参数。后台、API 和预览地址不参与该跳转。禁止在 Vercel 再把主域名重定向到 www，否则评论来源校验会失败。后台会话按主机隔离，建议从主域名登录。

**访客提交**只接受主域名。Turnstile 加载失败或超时应保留草稿供重试。服务端通过验证后按 IP 在滚动 60 秒内最多接受三次提交，写入失败也占用名额。普通技术链接可直接发表，正文、昵称或主页命中待审词时隐藏待审。

**管理词表**在「评论管理 → 评论防护」按行编辑，添加样本只改草稿。保存时 `PATCH /api/adminComments?view=protection` 接受 `previous` 和 `words` 两个数组，代理比较原值、写入并回读。冲突时刷新后合并。不要用全量人工审核或直接拦截代替待审。

**发布验收**先检查两个项目的生产提交和域名归属，再核对留言板历史路径、后台脱敏摘要及公开评论。配置状态不能证明真人验证成功。变更验证流程时另测真实浏览器发言、回复、失败重试、第四次限流、隐藏和恢复。模拟测试使用隔离库，禁止使用生产密钥。新旧版本不兼容时先暂停写入。

## 前端维护入口

- 文章阅读交互：`source/js/aoiblog-home.js`、`source/css/aoiblog-post.css` 与 `source/css/aoiblog-home.css`。
- 首页文章卡片：`source/css/aoiblog-home.css`。
- 站内搜索：Fluid 生成 `local-search.xml`，`scripts/public-vendor.js` 将 `source/js/local-search.js` 用作搜索脚本。关键词按字面匹配，索引内容只显示为文本，结果仅链接到站内路径。
- TOC：Fluid 主题配置和文章标题层级；移动端交互由文章阅读回归覆盖。
- 后台页面：`source/admin/index.html`。
- 评论注入：`scripts/twikoo-path.js`。

修改后台页的内联脚本或样式时，须按 HTML 解析后的 LF 换行计算 SHA-256/Base64，并同步更新 `vercel.json` 中 `/admin` 与 `/admin/(.*)` 两条 CSP；`npm run test:news` 会校验哈希，否则部署后的后台资源会被拦截。

UI 调整只改样式和交互时，不要顺带修改现有展示文案。

## 验证

| 改动 | 验证 |
| --- | --- |
| 文章阅读页、博客脚本或样式 | `npm run test:post` 与 `npm run test:news` |
| 更新日志数据 | `npm run build`，核对 `dist/changelog/index.html` |
| 后台页面 | `npm run test:post` 与 `npm run test:news` |
| `api/` | `npm run test:news` |
| 评论注入脚本与 `tools/twikoo-client.js` | `npm run test:post` 与 `npm run test:news` |
| 配置、依赖或完整交付 | `npm run build` |

验证后确认文章页、`/admin/`、评论区和永久链接仍能加载；检查 `git status --short`，清理测试或预览产生的临时文件。
