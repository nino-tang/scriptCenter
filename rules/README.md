# rules/

规则刮削源目录：每个 `*.source.json` 文件是一个可被 mediaStudio 安装的规则源（HTML 页面规则或 API 规则）。

- 顶层必须为 JSON 对象，`schemaVersion: 1`，`id` / `name` / `version` / `type`（`html` 或 `api`）必填。
- `id` 规则：小写字母或数字开头，只含小写字母、数字和 `. _ -`，最长 64；发布后不要改。
- 结构以 mediaStudio 自带模板为底改：`apps/desktop/src-tauri/resources/templates/html.source.json` 与 `api.source.json`（软件「导入向导」里也能把模板导出到数据目录）。
- `allowedDomains` 决定规则可以访问的域名；`network.minIntervalMs` 控制限速。

示例（HTML）：

```json
{
  "schemaVersion": 1,
  "id": "example-html",
  "name": "示例站点（HTML 页面）",
  "version": "1.0.0",
  "type": "html",
  "baseUrl": "https://example.com",
  "allowedDomains": ["example.com"],
  "supports": ["standard"],
  "priority": 50
}
```

完整字段见 mediaStudio 仓库 `docs/source-dev-guide.md`。