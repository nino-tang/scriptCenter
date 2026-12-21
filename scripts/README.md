# scripts/ —— 爬虫脚本源（`*.user.js`）

每个 `*.user.js` 文件是一个可被 mediaStudio 导入为动态源的爬虫脚本，运行在受限 QuickJS 沙箱里。头部的解析与准入规则来自 mediaStudio 的 `parse_manifest` / `descriptor_for` / `parse_script_source`，与导入向导完全一致。

## UserScript 头

```
// ==UserScript==
// @id          my-crawler        // 显式稳定 ID（见下）
// @name        My Crawler        // 必填（展示名，同名键只认第一个）
// @version     1.0.0             // 必填（索引需要）；缺省值在导入向导里是 0.0.0，且每次改动要加一
// @description 一句话说明         // 可省略；桌面端会展示
// @author      you               // 可重复，去重保序
// @domain      www.example.com   // 可重复；@match 是别名；scheme / www. / *. 前缀会被剥掉后转小写
// @sourceType  scraper           // 必须为 scraper（大小写不敏感），否则不能注册为刮削源
// @apiVersion  1                 // 必须为 1（当前只支持协议版本 1）
// @entry       fetchMovie        // 必须；脚本内要挂到全局的入口函数名
// @permission  http, log, cache  // 逗号分隔；只允许 http / log / cache
// @supports    standard,fc2      // 逗号分隔的番号类型，缺省 = 全部支持
// @priority    10                // 32 位整数，越大越先尝试，缺省 0
// @interval    1000              // 同站最小请求间隔（毫秒），缺省 0
// @mode        primary           // primary | fill | image | fallback | manual，缺省 primary
// ==/UserScript==
```

| 键 | 必填 | 说明 / 校验 |
|---|---|---|
| `@id` | 是（本仓库约定） | 导入向导里省略会从 `@name` 生成，纯中文名会生成相同的 `user-script`，所以必须显式写。格式：小写字母或数字开头，只含小写字母、数字和 `. _ -`，最长 64；**发布后不要改** |
| `@name` | 是 | 非空 |
| `@version` | 是 | 字母或数字开头，最长 80，只含字母、数字和 `. _ - +`，不能以点结尾，不能是 Windows 保留名；与索引里的 `version` 一致 |
| `@description` | 否 | 列表展示用 |
| `@author` | 否 | 可重复 |
| `@domain` / `@match` | 建议 | 可重复。声明后 `ctx.http` 的所有请求 host 必须相等或是其子域，否则 `E_BLOCKED`；**为空则不限制域名**（v1 兼容），所以请显式声明最小集合 |
| `@sourceType` | 是 | 必须为 `scraper` |
| `@apiVersion` | 是 | 必须为 `1`（非整数直接判头无效） |
| `@entry` | 是 | 入口函数名，如 `fetchMovie`；脚本里要 `globalThis.<entry> = fn` |
| `@permission` | 建议 | 只允许 `http`、`log`、`cache`；未知值判头无效。**未声明 `http` 时 `ctx.http` 调用会被拒（`permission_denied`）**；`log` 仅作声明展示（不强制）；`cache` 控制 `ctx.cache` |
| `@supports` | 否 | 逗号分隔，大小写不敏感；取值必须是引擎认识的番号类型（如 `standard`、`fc2`、`heyzo`），不认识会在导入时报错 |
| `@priority` | 否 | i32 |
| `@interval` | 否 | 无符号整数（毫秒） |
| `@mode` | 否 | `primary` / `fill` / `image` / `fallback` / `manual` |

## 沙箱与 `ctx` API

脚本里**没有** `fetch` / `XMLHttpRequest` / `require` / `process` / `console`，只有 `ctx` 与 `input`：

| 成员 | 说明 |
|---|---|
| `ctx.input` | 只读输入对象（宿主注入的 JSON；含 `dvdId` 及番号类型字段） |
| `ctx.config` | 宿主配置快照（敏感键已递归剥除） |
| `ctx.http.get(url, opts?)` | → `{ status, body, url }`；`opts` 支持 `headers`、`timeoutMs` 等；受 `@domain` 与请求次数上限约束 |
| `ctx.http.postForm(url, fields, opts?)` | `application/x-www-form-urlencoded` POST |
| `ctx.cache.get/set/delete/clear` | 脚本作用域 KV（进程内 `MemoryCache`，重启失效）；`set(key, value, ttlMs?)` |
| `ctx.assets.add({ kind, url, label? })` | 收集图片；`kind ∈ poster / fanart / still / preview` |
| `ctx.json.get(value, path)` | `path` 为段数组或字符串（对象键逐段下钻，数组用数字下标；缺路径返回 `null`） |
| `ctx.html.select(html, selector)` | 返回 `{ text, html, attrs }` 列表 |
| `ctx.log.debug/info/warn/error(...)` | 进入脚本日志（敏感词掩码、截断 8 KiB） |

返回值（`fetchMovie(ctx, input)`）为对象，常用字段：`dvdId`、`title`、`titleZh`、`titleJa`、`plot`、`releaseDate`、`durationMin`、`studio`、`label`、`series`、`director`、`rating`、`actresses`、`genres`、`assets`（`{ kind, url, referer?, order? }[]`）。缺失字段返回 `null`，不要用空串冒充。

## 必须遵守的编写规则

- **番号精确匹配**：搜索页按番号精确比较后才进详情；目标显式带前导零时零位必须一致（`MBD-016` ≠ `MBD-16`），目标未写零时兼容站点补零（`SSIS-1` ↔ `SSIS-001`）。相似番号必须 `E_NOT_FOUND`，禁止「取第一条」。
- **错误一律 `throw new Error("E_XXX: 说明")`**，宿主只认前缀：
  - `E_NOT_FOUND` → `not_found`（不重试）
  - `E_BLOCKED` / `E_PERMISSION` → `blocked` / `permission_denied`
  - `E_NETWORK` / `E_TIMEOUT` → `network_unavailable` / `script_timeout`（可重试）
  - 其余 / `E_PARSE` / 未知前缀 → 解析类错误
- 脚本文件体积上限 1 MiB；执行有超时与内存上限。
- 最省事的写法：复制 `example-crawler.user.js`（导入向导模板 `crawler.user.js` 的副本）再改。完整规格见 mediaStudio 仓库 `docs/script-source-spec.md` 与 `docs/source-dev-guide.md`。