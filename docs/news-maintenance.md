# 日报维护手册

日报已从博客下线。源码和历史数据保留在公开 Git 仓库中，生成和定时检查保持停用。下方的运行步骤供恢复时参考，任何手动运行管线或恢复调度前，先在隔离环境重新审计 Python 依赖、处理告警并通过离线回归。领域用词以 [日报术语表](../CONTEXT.md) 为准，架构取舍以 [ADR](adr/) 为准。

## 系统概览

- `news-pipeline/` 负责抓取、筛选、事件归并、评分、内容生成、审计和发布数据。
- `source/news/` 保留静态应用与数据。Hexo 的 `exclude` 排除整个 `news/**`，`.vercelignore` 同时排除 `source/news/` 和 `news-pipeline/`。
- 原个人状态接口移至 `news-pipeline/archive/newsState.js` 供离线回归。博客不再提供 `/api/newsState`，登录后也不能通过博客查询历史记录。
- `daily-news.yml` 和 `rollout-heartbeat.yml` 已移除定时触发。手动入口仅供明确恢复后使用。

日报是个人化信号筛选器，不是新闻流。内容结构、事件线和客观性术语不要脱离 `CONTEXT.md` 自创新同义词。

## 配置入口

| 目标 | 文件 |
| --- | --- |
| 新闻源、深读源、热榜源 | `news-pipeline/sources.yaml` |
| 评分、阈值、标签、轨迹、生成、成本与保留窗口 | `news-pipeline/config.yaml` |
| 兴趣画像 | `source/news/data/interest_profile.md` |
| 主管线 | `news-pipeline/daily_news.py` |
| 页面骨架与样式 | `source/news/index.html`、`source/news/news.css` |
| 前端行为 | `source/news/js/` |
| 手动生成与发布 | `.github/workflows/daily-news.yml` |

新增信源先验证 GitHub Actions 出口可达性和近期更新，再用 `source_health.json`、入选结构与漏读记录证明供给缺口。信源终局结论保存在 `sources.yaml` 尾部注释；尚未完成的评估见 [日报信源待办](news_source_roadmap.md)。不得通过关闭 TLS 校验、提交私有信任锚或把密钥写入 URL 配置绕过抓取问题。

## 手动恢复与部署

日常验证使用[离线回归](#验证)。下列工作流都没有定时触发。

- `daily-news.yml` 默认的 `validate` 会运行生成管线，可能调用付费服务。生成作业只有仓库读取权限。仅在 `main` 明确选择 `publish` 时，发布作业才可写入 `source/news/data/` 下的生成数据，排除个人状态。提交数据不会重新开放博客访问。
- `rollout-heartbeat.yml` 在 `main` 检查质量台账，发现缺口时可能向 Issue 写入记录。

仓库配置：

| 类型 | 名称 | 用途 |
| --- | --- | --- |
| Secret | `STEPFUN_API_KEY`、`DEEPSEEK_API_KEY` | LLM provider 凭证 |
| Secret | `RSSHUB_BASE`、`RSSHUB_KEY` | 可选的自建 RSSHub 源 |
| Secret | `VERCEL_DEPLOY_HOOK` | 生产 manifest 未更新时触发自愈部署 |
| Variable | `LEDGER_ISSUE` | 质量台账 Issue 号 |

`RSSHUB_BASE` 必须包含 `http://` 或 `https://`，其地址和 key 都视为秘密。日志必须通过现有脱敏路径输出，不依赖 GitHub 自动打码。

保留的部署探测使用旧地址 `https://www.aoiblog.top/news/data/manifest.js`，不跟随重定向。恢复发布前先核对 `SITE_MANIFEST` 与生产主域名，确认站点已重新提供清单。

## 本地运行

安装锁定依赖：

```powershell
py -3.12 -m pip install --require-hashes -r news-pipeline/requirements.txt
```

只抓取、不调用 LLM：

```powershell
py -3.12 news-pipeline/daily_news.py --dry-run
```

完整手动生成前，按 `config.yaml` 的活动 provider 设置 `STEPFUN_API_KEY` 或 `DEEPSEEK_API_KEY`，需要 RSSHub 时再设置对应变量：

```powershell
$env:DATA_DIR = "<repository-outside-temp-directory>"
py -3.12 news-pipeline/daily_news.py
```

默认输出到已忽略的 `news-pipeline/data/`；验收时应把 `DATA_DIR` 指向仓库外临时目录，禁止直接写 `source/news/data/`。客观性 shadow 使用 `--objectivity-shadow`，只在明确需要采样时运行；它会复制数据树到临时快照，不应改动生产数据。

## 数据与隐私边界

`source/news/data/` 保留管线和原页面 API 生成的历史数据。除 `interest_profile.md` 的偏好要点外，不要手工维护生成数据。

| 数据 | 职责 |
| --- | --- |
| `daily/`、`manifest.js` | 每日日报数据与日期索引 |
| `all/`、`search_index.js`、`feed.xml` | 全部动态、搜索与 RSS 派生产物 |
| `events.json` | 跨天事件登记表 |
| `score_history.json` | 动态精选线账本 |
| `quality-health.json`、`source_health.json`、`deep_health.json` | 质量与信源诊断 |
| `weekly/`、`weekly-health.json` | 周综述与重试状态 |
| `feedback.json`、`read_later.json`、`favorites.json`、`misses.json` | 个人状态 |
| `interest_profile.md` | 可人工维护的兴趣画像 |

个人状态文件通过 Hexo `exclude` 和 `.vercelignore` 排除在静态部署之外，但仍以公开 Git 仓库为存储后端。任何状态文件都不得写入秘密、隐私正文或可识别个人身份的信息；需要真正私密的数据时必须迁移到私有存储并处理既有 Git 历史。

归档期间不新增个人状态写回。损坏或结构错误的数据必须显式失败，不能静默当空列表覆盖。单词本已停用，`api/vocab.js` 已删除，`vocab-book.json` 与 `vocab/` 只保留恢复材料。

日报发布把 `daily/YYYY-MM-DD.js`、`manifest.js` 和 `events.json` 视为同一可回滚事务。不要绕过管线分别替换这些文件，也不要手工修补评分或事件登记历史。

## 归档代码的页面与兼容约定

以下约定用于离线测试和日后恢复。线上不保留历史阅读入口。

- 页面路由继续使用 `/news/?view=...`；详情路由为 `/news/?date=YYYY-MM-DD&type=news|deep|paper&item=<id>`，旧式无 `type` 链接按新闻兼容。
- 日报、周报、时间线、详情、全部动态、档案、收藏和搜索共用同一静态外壳与主题状态。
- 历史数据缺少新字段时静默降级；新代码不得要求回填全部旧日报才能加载。
- 新闻详情按“来龙／起因 → 现状 → 走向”组织，材料不足时省略缺失段落；旧新闻 `why` 与 `significance` 不再显示。
- 所有进入 HTML 的文本必须转义；所有外链必须由渲染端自身执行 HTTP(S)、控制字符和协议相对 URL 校验，不能只依赖管线上游。
- 离线回归保留原接口的签名会话校验和历史收藏、稍后读的只读行为。
- 视觉基准位于 [日报视觉基准](visual-baselines/news-editorial/)，用于人工对照，不参与运行时加载。

详细字段取舍和兼容理由见对应 ADR，尤其是事件线、跨源复述、次级摘要、客观性、材料等级和周综述相关记录；维护手册不复制算法阈值和模型 wire contract。

## 字体维护

`source/news/fonts/noto-serif-sc-700/` 托管 Noto Serif SC Bold 的全覆盖 WOFF2 分片，只用于刊头、标题、栏目名和数字。项目只托管 `700` 字重；每处 `--serif` 用法必须显式声明 `font-weight: 700`。

`tools/font-subsets/news-serif-sc.txt` 是首屏热区，不是字符覆盖合同。语料增长无需重生成；只有重新调优首屏传输时才同时更新字符清单和字体分片。再生成流程：

1. 在固定仓库状态运行 `node tools/font-subsets/build-news-serif-chars.cjs`。
2. 在仓库外临时目录安装固定版本 `cn-font-split@7.4.3`，通过 `NODE_PATH` 提供依赖。
3. 清空目标目录旧 WOFF2 后运行 `node tools/generate-news-font.cjs <NotoSerifSC-Bold.otf> tools/font-subsets/news-serif-sc.txt source/news/fonts/noto-serif-sc-700`。
4. 保留生成的 WOFF2、`result.css` 与 `OFL.txt`，删除 `index.proto` 和临时依赖；OTF 不入库。
5. 运行 `npm run test:news`，检查结构性、每日增量与合计三条冷传输预算。

字体版本、覆盖策略和预算理由见 [ADR 0013](adr/0013-serif-font-full-coverage-chunking.md)。

## 验证

| 改动 | 验证 |
| --- | --- |
| 日报前端、静态路由、个人操作或字体 | `npm run test:news` |
| `api/` | `npm run test:news` |
| 管线、评分、聚类、轨迹、审计、健康度、深读、周报、RSS 或索引 | `py -3.12 -m pytest news-pipeline/tests -q` |
| 客观性审计 | `py -3.12 -m pytest news-pipeline/tests/test_objectivity_audit.py -q` |
| shadow 隔离 | `py -3.12 -m pytest news-pipeline/tests/test_shadow_rollout.py -q` |
| 完整交付 | `npm run build` |

Python 回归不调用 LLM、不联网。`news-pipeline/tests/test_pipeline.py` 是历史独立脚本，不作为交付验收入口。修改依赖后还需运行锁文件重建检查和 `pip install --dry-run --require-hashes`；修改 Node 依赖后运行 `npm ci`、`npm audit --omit=dev` 及受影响功能回归。

构建后确认 `dist/news/` 不存在，导航、站内搜索、站点地图和订阅没有指向日报的条目，且 `dist/admin/index.html` 仍可用。上线后分别核对主域名和仍可访问的旧部署，覆盖 `/news/`、旧详情链接、`/news/data/manifest.js`、`/news/data/feed.xml` 和 `/api/newsState`，确认均不再提供日报内容。测试或预览结束后删除仓库内临时数据和工具目录。

如明确恢复历史阅读，先在隔离预览中重新配置静态输出和日报专用 CSP，单独排除个人状态、兴趣画像及单词本。恢复页面、个人状态接口和生成调度应分别决定。
