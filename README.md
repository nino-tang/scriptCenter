# scriptCenter

mediaStudio「刮削中心 → 远端更新」的源仓库：存放三类可被导入向导安装的刮削源，并由 GitHub Actions 自动维护索引 `sources.index.json`。

| 形态 | 文件 | `kind` | 适用 | 执行者 |
|---|---|---|---|---|
| HTML 规则 | `rules/*.source.json`（`type: html`） | `html` | 服务端渲染的搜索页 + 详情页 | 规则引擎（无脚本、无网络外权限） |
| API 规则 | `rules/*.source.json`（`type: api`） | `api` | 站点有 JSON 接口 | 规则引擎 + JsonPath 子集 |
| 爬虫脚本 | `scripts/*.user.js` | `script` | 需要计算、分页、签名、多步请求 | 受控 JS 沙箱（QuickJS） |

编写规则与 mediaStudio 导入向导（`source.inspectFile` → `parse_external` → `stage_source`）完全一致：**本仓库 `tools/build-index.mjs` 能通过的文件，导入向导就能导入；生成索引失败的文件不应该进仓库。**

## 目录结构

```
scriptCenter/
├─ .gitattributes                    ← 统一 LF，保证 Windows 与 CI 算出的 sha256 一致
├─ .github/workflows/build-index.yml ← 推送后自动重建索引并回提交
├─ sources.index.json                ← 索引清单（自动生成，不要手改）
├─ tools/build-index.mjs             ← 索引生成脚本（Node 20+）
├─ scripts/                          ← 爬虫脚本（*.user.js）
│  ├─ README.md                      ← 脚本编写规则（UserScript 头 / ctx / 错误码）
│  ├─ example-crawler.user.js        ← 示例（导入向导模板 crawler.user.js 副本）
│  ├─ javdb-script.user.js           ← JavDB（内置 JavDB 适配器抽出的脚本源，id: javdb-script）
│  ├─ jav321-script.user.js          ← Jav321（内置 Jav321 适配器抽出的脚本源，id: jav321-script）
│  └─ javlibrary-script.user.js      ← JavLibrary（按站点页面结构新写的脚本源，id: javlibrary-script）
└─ rules/                            ← 规则源（*.source.json）
   ├─ README.md                      ← 规则编写规则（HTML / API / 清洗器 / 错误码）
   ├─ example-html.source.json       ← 示例（导入向导模板 html.source.json 副本）
   └─ example-api.source.json        ← 示例（导入向导模板 api.source.json 副本）
```

## 内置源脚本（从 mediaStudio 内置适配器抽出）

| 脚本 | `id` | 对应内置源 | 说明 |
|---|---|---|---|
| `scripts/javdb-script.user.js` | `javdb-script` | `javdb`（`crates/scrape/src/sources/javdb.rs`） | GET 搜索页按番号精确匹配（字母数字大写后相等）→ 详情面板字段、封面、剧照（≤ 20 张）；`@supports standard,fc2`，`@priority 10`，`@interval 2000` |
| `scripts/jav321-script.user.js` | `jav321-script` | `jav321`（`crates/scrape/src/sources/jav321.rs`） | POST `/search`（`sn=番号`）解析详情面板字段、海报、fanart、预览视频；`@supports standard,amateur,date_code,heyzo,tokyo_hot,kin8`，`@priority 30`，`@interval 2000` |
| `scripts/javlibrary-script.user.js` | `javlibrary-script` | 内置 `javlibrary`（当前 `Blocked 403`，无适配器） | `GET /{lang}/vl_searchbyid.php?keyword=番号` 精确匹配 `.video .id`（目标未写零兼容站点补零，目标带零严格）→ 详情页 `#video_info` 字段（识别码/发行日期/长度/导演/制作商/发行商/评分/类别/演员）、`#video_jacket_img` 海报、`div.previewthumbs a` 剧照（≤20）；`@supports standard`，`@priority 90`，`@interval 3000` |

- `javlibrary-script` 注意：JavLibrary 套 Cloudflare 人机验证（`Just a moment...`），普通 HTTP 客户端常被 403 挑战拦截（内置源也因此标记 403 Blocked）；脚本会明确抛 `E_BLOCKED`，需在可直连的网络、可用镜像（`ctx.config.mirrors[0]`，自定义域名要补进 `@domain`）或完成验证的出口上使用。

- 脚本 `id` 刻意不与内置源同名：软件注册动态源时拒绝覆盖内置 ID（`javdb` / `jav321` 受保护），同名会注册失败。
- 两个脚本均已用内置适配器的离线 fixture（IPX-535 / SSIS-001 / 搜索未命中）跑通脚本沙箱 `fetchMovie` → `RawMovie` 映射；站点改版时同步修改脚本并递增 `@version`。
- 支持 `ctx.config.mirrors[0]` 自定义站点根、`ctx.config.referer` 自定义 Referer；自定义镜像域名需自行补到 `@domain`。

## 编写一个源

**共同约束**

- `id`：小写字母或数字开头，只含小写字母、数字和 `. _ -`，最长 64（`is_valid_source_id`）；**发布后不要再改**，改 ID 等于发布了一个新源。
- `version`：字母或数字开头，最长 80，只含字母、数字和 `. _ - +`，不能以点结尾，不能是 Windows 保留名（CON / PRN / AUX / NUL / COM0-9 / LPT0-9）。每次改动内容都加一。
- 文件名：脚本必须 `*.user.js`，规则必须 `*.source.json`。

**爬虫脚本 `scripts/xxx.user.js`**（细节见 [scripts/README.md](scripts/README.md)）

```js
// ==UserScript==
// @id          my-crawler        ← 必填（导入向导可由 @name 生成，但纯中文名会撞 user-script，必须显式写）
// @name        My Crawler
// @version     1.0.0
// @description 一句话说明
// @author      you
// @domain      www.example.com   ← 可重复，也可用 @match；声明后所有请求必须命中这些域名
// @sourceType  scraper           ← 必须，且 @apiVersion 1、@entry 缺一不可
// @apiVersion  1
// @entry       fetchMovie
// @permission  http, log, cache  ← 仅允许 http / log / cache（未声明 http 不能发请求）
// @supports    standard          ← 逗号分隔的番号类型，缺省 = 全支持
// @priority    10
// @interval    1000              ← 毫秒
// @mode        primary           ← primary | fill | image | fallback | manual
// ==/UserScript==
```

**规则源 `rules/xxx.source.json`**（细节见 [rules/README.md](rules/README.md)）

```json
{
  "schemaVersion": 1,
  "id": "my-html-rule",
  "name": "My Site（HTML）",
  "version": "1.0.0",
  "type": "html",
  "baseUrl": "https://example.com",
  "allowedDomains": ["example.com"],
  "supports": ["standard"],
  "priority": 50
}
```

`type` 只能是 `html` 或 `api`；完整字段照 `rules/example-html.source.json` / `rules/example-api.source.json` 改（`detail.fields`、`fields` 的键名不要改，只改选择器 / JSONPath）。

## 添加 / 更新流程

1. 在 `scripts/` 或 `rules/` 下新增 / 修改源文件，记得把版本号加一。
2. 本地自检（可选但推荐）：
   ```bash
   node tools/build-index.mjs           # 生成 sources.index.json（同时按导入口径校验每个源）
   node tools/build-index.mjs --check   # 只校验索引是否最新
   ```
3. 提交并推送到 `main`。GitHub Actions 会自动运行 `node tools/build-index.mjs` 重建 `sources.index.json` 并回提交（约 1 分钟内完成）。
4. 软件「刮削中心 → 来源 → 远端更新 → 检查更新 → 更新所选」。

> 也可以只 push 源文件不跑本地脚本，Actions 会生成索引。但**源文件本身不合规时 Actions 会失败**（红色 ✗），需要按日志修正后重推。

## 索引 `sources.index.json`

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-12-21T01:20:00.000Z",
  "sources": [
    {
      "id": "example-api",
      "kind": "api",
      "version": "1.0.0",
      "name": "示例站点（JSON API）",
      "description": "……",
      "path": "rules/example-api.source.json",
      "sha256": "……64 位小写十六进制……"
    },
    {
      "id": "example-crawler",
      "kind": "script",
      "version": "1.0.0",
      "name": "示例爬虫源（离线样例）",
      "description": "……",
      "path": "scripts/example-crawler.user.js",
      "sha256": "……"
    }
  ]
}
```

| 字段 | 说明 |
|---|---|
| `id` | 源唯一 ID；与文件内 `@id`（脚本）或 `id`（规则）必须一致 |
| `kind` | `script`（爬虫脚本）/ `html`（HTML 规则）/ `api`（API 规则），由 `build-index.mjs` 按文件与 `type` 判定 |
| `version` | 与文件内版本号一致 |
| `name` / `description` | 列表展示用（`description` 可省略） |
| `path` | 相对仓库根的路径，由生成脚本写入 |
| `sha256` | 文件内容 SHA-256，软件下载后强制校验，不符不落盘 |
| `minAppVersion` | 可选（脚本不生成，需要时手工加）；软件版本低于它时标记 `incompatible` |

约束：清单 ≤ 256 KiB、条目 ≤ 200、`id` 不重复、`sha256` 必填；远端清单未出现本地源不会被删除。

## 软件里怎么填

在 mediaStudio「刮削中心 → 来源 → 远端更新」里填以下任一地址：

- 清单地址：`https://raw.githubusercontent.com/nino-tang/scriptCenter/main/sources.index.json`
- 或直接填仓库链接：`https://github.com/nino-tang/scriptCenter`（软件会换算成上面的 raw 地址）
- 镜像前缀（推荐填在「镜像前缀（可选）」输入框，主地址网络失败时自动重试，清单和脚本文件都会走镜像）：
  - `https://gh-proxy.com`（本机实测可用，拼接后为 `https://gh-proxy.com/https://raw.githubusercontent.com/...`）
- 备选镜像（网络不畅时整条替换清单地址；下载脚本文件仍基于该清单地址所在目录拼接）：
  - `https://cdn.jsdelivr.net/gh/nino-tang/scriptCenter@main/sources.index.json`

## 注意事项

- 新增 `@permission`、`@domain` / `@match` 或规则的 `allowedDomains` 时，软件会要求用户在更新前显式确认，属于正常行为。
- 远端只提供源文件；软件不会因为远端变化而自动启用新源、删除本地源或修改本地启停 / 优先级 / 配置。
- GitHub raw 有约 5 分钟 CDN 缓存，刚推送完立刻在软件里检查可能还是旧清单，稍等再试。
- 没有 `@sourceType scraper` + `@apiVersion 1` + `@entry` 的 `.user.js` 不是刮削源（旧式脚本只能在脚本面板独立试跑），`build-index.mjs` 会直接报错。