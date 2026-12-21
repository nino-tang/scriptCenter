# scriptCenter

mediaStudio「刮削中心 → 远端更新」的源仓库：存放刮削脚本（`scripts/*.user.js`）与规则源（`rules/*.source.json`），并由 GitHub Actions 自动维护索引 `sources.index.json`。

## 目录结构

```
scriptCenter/
├─ sources.index.json          ← 索引清单（自动生成，不要手改）
├─ scripts/                    ← 脚本源（*.user.js）
│  └─ example-source.user.js   ← 示例模板
├─ rules/                      ← 规则源（*.source.json，当前为空）
├─ tools/build-index.mjs       ← 索引生成脚本
└─ .github/workflows/build-index.yml  ← 推送后自动重建索引
```

## 添加 / 更新一个脚本源

1. 在 `scripts/` 下新增或修改 `xxx.user.js`，头部必须包含（模板见 `scripts/example-source.user.js`）：

   ```js
   // ==UserScript==
   // @id          my-source        ← 必填、全局唯一、发布后不要改
   // @name        My Source
   // @version     1.0.0            ← 每次改动都加一
   // @description 一句话说明
   // @domain      example.com
   // @sourceType  scraper          ← 必须
   // @apiVersion  1                ← 必须
   // @entry       fetchMovie       ← 必须
   // @permission  http, log, cache
   // @supports    standard
   // @priority    10
   // @mode        primary
   // @interval    1000
   // ==/UserScript==
   ```

2. 提交并推送到 `main`。GitHub Actions 会自动运行 `node tools/build-index.mjs` 重建 `sources.index.json` 并回提交（约 1 分钟内完成）。
3. 本地也可以手动生成：`node tools/build-index.mjs`（校验是否最新：`node tools/build-index.mjs --check`）。

> 规则源同理：把 `.source.json` 放到 `rules/`（`schemaVersion: 1`，`id` / `name` / `version` 必填，格式以桌面端模板 `apps/desktop/src-tauri/resources/templates/{html,api}.source.json` 为准）。

## 索引 `sources.index.json`

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-12-21T08:00:00.000Z",
  "sources": [
    {
      "id": "example-source",
      "kind": "script",
      "version": "1.0.0",
      "name": "示例脚本源",
      "description": "离线示例，演示脚本头部与索引生成",
      "path": "scripts/example-source.user.js",
      "sha256": "……64 位小写十六进制……"
    }
  ]
}
```

| 字段 | 说明 |
|---|---|
| `id` | 源唯一 ID；与文件内 `@id` / 规则 `id` 必须一致 |
| `kind` | `script`（`.user.js`）或 `rule`（`.source.json`） |
| `version` | 语义化版本；文件内版本号必须与之一致 |
| `name` / `description` | 列表展示用（`description` 可省略） |
| `path` | 相对仓库根的路径，由生成脚本写入 |
| `sha256` | 文件内容 SHA-256，用于下载后完整性校验 |
| `minAppVersion` | 可选（脚本不生成，需要时手工加）；低于该版本的应用会标记不兼容 |

约束：清单 ≤ 256 KiB、条目 ≤ 200、`id` 不重复、`sha256` 必填；修改文件但不改 `@version` 也会被识别为可更新（按校验和判定）。

## 软件里怎么填

在 mediaStudio「刮削中心 → 来源 → 远端更新」里填以下任一地址：

- 清单地址：`https://raw.githubusercontent.com/nino-tang/scriptCenter/main/sources.index.json`
- 或直接填仓库链接：`https://github.com/nino-tang/scriptCenter`（软件会换算成上面的 raw 地址）
- 备选镜像（网络不畅时整条替换）：
  - `https://cdn.jsdelivr.net/gh/nino-tang/scriptCenter@main/sources.index.json`
  - `https://gh-proxy.org/https://raw.githubusercontent.com/nino-tang/scriptCenter/main/sources.index.json`

## 注意事项

- **不要改已发布源的 `@id` / `id`**：改 ID 等于发布了一个新源，旧源不会收到更新。
- 新增 `@permission` 或 `@domain` 时，软件会要求用户在更新前显式确认，属于正常行为。
- 远端只提供源文件；软件不会因为远端变化而自动启用新源、删除本地源或修改本地启停/优先级/配置。
- GitHub raw 有约 5 分钟 CDN 缓存，刚推送完立刻在软件里检查可能还是旧清单，稍等再试。