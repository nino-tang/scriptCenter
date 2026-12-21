# rules/ —— 规则刮削源（`*.source.json`）

每个 `*.source.json` 是声明式规则源，由规则引擎执行（不跑 JS）。与 mediaStudio 导入向导的 `RuleDoc::parse` 校验口径一致：**`type` 必须是 `html` 或 `api`**。

| 形态 | `type` | 适用 |
|---|---|---|
| HTML 规则 | `html` | 服务端渲染的搜索页 + 详情页（CSS 选择器子集） |
| API 规则 | `api` | 站点 JSON 接口（JsonPath 子集） |

两份可直接改的示例：`example-html.source.json`、`example-api.source.json`（导入向导模板 `html.source.json` / `api.source.json` 的副本）。

## 顶层字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `schemaVersion` | 是 | 只能是 `1` |
| `id` | 是 | 小写字母或数字开头，只含小写字母、数字和 `. _ -`，最长 64；发布后不要改 |
| `name` | 是 | 展示名 |
| `version` | 是 | 字母或数字开头，最长 80，只含字母、数字和 `. _ - +`，不能以点结尾；每次改动加一 |
| `type` | 是 | `html` 或 `api` |
| `author` / `description` | 否 | 展示用 |
| `baseUrl` | 是 | 站点根地址，`{{baseUrl}}` 与相对 URL 的基准 |
| `allowedDomains` | 建议 | 允许访问的域名数组；重定向后的域名同样受它约束，图片域名也要在内 |
| `supports` | 否 | 番号类型数组，缺省全支持 |
| `priority` | 否 | 整数，越大越先尝试（缺省 50 左右） |
| `mode` | 否 | `primary` / `fill` / `image` / `fallback` / `manual` |
| `ratingScale` | 否 | 评分制，`5` 时引擎 ×2 归一为 0–10；缺省 10 |
| `network` | 否 | `{ timeoutMs, minIntervalMs, retry }`：`timeoutMs` ≤ 60000（超出被钳制）、`retry` ≤ 3、`minIntervalMs` 与用户覆盖值取 max |

**HTML 规则（`type: html`）**：`search { method, url, items: { row: { selector } }（也可简写 "items": ".movie-item"）, id: { selector, attr }, detailUrl: { selector, attr } }` + `detail { fields: { 字段名: { selector, attr?, multiple?, cleaners?, alternateSelectors? } }, assets: { poster/fanart/stills/preview: { selector, attr?, multiple? } } }`。

**API 规则（`type: api`）**：`request { method, url }` + `fields: { 字段名: "JSONPath" }` + `assets: { poster/fanart/stills/preview: "JSONPath" }`。JSONPath 只支持 `$`、`.key`、`[n]`、`[*]` 及串联（如 `$.data.actors[*].name`）；缺失路径返回空值并记诊断。对象/数组形态不经 `cleaners`。

**字段键名**（`detail.fields` / `fields`）不要改，只改选择器 / JSONPath：`dvdId`（必须与请求番号一致，否则整份结果按 `dvd_mismatch` 拒收）、`cid`、`title`、`titleZh`、`titleJa`、`plot`、`releaseDate`、`durationMin`、`studio`、`label`、`series`、`director`、`rating`、`actresses`、`genres`；资产 `poster`、`fanart`、`stills`、`preview`。

## 变量模板（URL / 请求路径里）

共 8 个变量，名字固定：`{{dvdId}}`、`{{dvdIdLower}}`、`{{dvdIdUpper}}`、`{{dvdIdCompact}}`（去分隔符）、`{{prefix}}`、`{{number}}`（番号前缀与数字段）、`{{baseUrl}}`、`{{detailUrl}}`（详情阶段可用）。拼错的变量名或未闭合的 `{{` 在校验阶段报 `schema_invalid`，不会静默替换。

## HTML 选择器（CSS 子集）

支持 `tag`、`.class`、`#id`、`[attr=value]`，以及后代（空格）与子代（`>`）。**不支持** `:nth-child`、兄弟选择器、伪元素与 XPath——需要这些时改用脚本源。`attr` 取 `text`、`html` 或任意属性名，缺省 `text`。

## 清洗器 `cleaners`（有序链）

`trim`、`replace`、`regex`、`split`、`unique`、`date`（归一 `YYYY-MM-DD`）、`duration`（归一为分钟整数）、`absoluteUrl`（`"site"` / `"detail"` / `"auto"` / 字面 URL）、`stripHtml`。每个清洗器都是全函数，失败不中断链路，而是把诊断写进该字段的 `diagnostic`。`alternateSelectors` 是主选择器为空时的兜底顺序，命中哪个会记进字段来源。

## 错误码（UI 与日志的唯一口径）

`network_unavailable`（可重试）、`not_found`、`dvd_mismatch`、`selector_invalid`、`field_invalid`、`need_login`、`permission_denied`、`script_timeout`（可重试）、`schema_invalid`。

## 注意

- 规则文件任何结构 / 语义问题都会在导入时报 `schema_invalid`（带 JSON Pointer）；本仓库 `tools/build-index.mjs` 先做基础校验（`schemaVersion`、`type`、`id`、`version`），更深的校验以软件导入向导为准。
- 站点改版后先改 `baseUrl` / `allowedDomains`，再按页面结构调整选择器 / JSONPath。
- 完整字段与调试方法见 mediaStudio 仓库 `docs/source-dev-guide.md`；校验 / 试跑用软件「导入向导 → 试跑台」，不要连真实站点做自动化测试。