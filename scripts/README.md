# scripts/

脚本刮削源目录：每个 `*.user.js` 文件是一个可被 mediaStudio 安装的动态源。

- 文件名随意（建议与 `@id` 一致），索引里的 `path` 由 `tools/build-index.mjs` 自动生成。
- 头部必填：`@id`、`@name`、`@version`、`@sourceType scraper`、`@apiVersion 1`、`@entry`。
- 可选：`@description`、`@author`、`@domain` / `@match`（可重复，决定允许请求的域名）、`@permission http, log, cache`、`@supports`（逗号分隔的番号类型）、`@priority`、`@interval`（毫秒）、`@mode`（primary / fill / image / fallback / manual）。
- 脚本运行在沙箱里：只能用 `ctx`（`input` / `config` / `http.get` / `http.postForm` / `html.select` / `json.get` / `cache` / `assets.add` / `log`），没有 `fetch`、`require`、`process`。
- 错误一律 `throw new Error("E_XXX: 说明")`，常见前缀：`E_NOT_FOUND`、`E_BLOCKED`、`E_NETWORK`、`E_PARSE`。

完整字段与 `ctx` API 见 mediaStudio 仓库 `docs/script-source-spec.md` 与 `docs/source-dev-guide.md`；最省事的写法是复制 `example-source.user.js` 再改。