// ==UserScript==
// @id          heyzo-javdb
// @name        HEYZO · JavDB（脚本）
// @version     1.0.0
// @author      media-studio
// @description 仅从公开搜索结果中按完整 HEYZO 番号补充标题、发行日期、评分和封面
// @sourceType  scraper
// @apiVersion  1
// @supports    heyzo
// @domain      javdb.com
// @permission  http
// @priority    30
// @interval    2000
// @mode        fill
// @entry       fetchMovie
// ==/UserScript==

globalThis.fetchMovie = function (ctx, input) {
  "use strict";
  const match = /^HEYZO[ ._-]?(\d{3,4})$/i.exec(String(input && input.dvdId || "").trim());
  if (!match) throw new Error("E_INVALID_ARGUMENT: 需要 HEYZO 番号");
  const dvdId = "HEYZO-" + match[1];
  const code = "HEYZO-" + match[1].padStart(4, "0");

  function get(url) {
    const { status, body } = ctx.http.get(url, { timeoutMs: 8000 });
    if (status === 404 || status === 410) throw new Error("E_NOT_FOUND: " + code);
    if ([401, 403, 429].includes(status) || /<title[^>]*>\s*(?:Just a moment|Access Denied)|cf-chl-/i.test(body))
      throw new Error("E_BLOCKED: JavDB 访问受限");
    if (status < 200 || status >= 300) throw new Error("E_NETWORK: HTTP " + status);
    if (!body || !body.trim()) throw new Error("E_NOT_FOUND: JavDB 空页面");
    return body;
  }

  const url = "https://javdb.com/search?q=" + code;
  const html = get(url);
  // 未登录时详情会跳转到登录页。只读搜索结果卡片，按 DOM 顺序分组，避免缺字段时串行。
  const card = ".toolbar + .movie-list > .item > a.box";
  const nodes = ctx.html.select(html, ["", " .video-title strong", " .cover img", " .score .value", " .meta"]
    .map(suffix => card + suffix).join(", "));
  let current;
  const results = [];
  for (const node of nodes) {
    if (node.tag === "a") {
      current = { title: (node.attrs.title || "").trim(), href: node.attrs.href };
      results.push(current);
    } else if (current) {
      if (node.tag === "strong") current.id = node.text.trim().toUpperCase();
      if (node.tag === "img") current.cover = node.attrs.src || "";
      if (node.tag === "div") current.date = node.text.trim();
      if (node.tag === "span") current.score = parseFloat(node.text.trim());
    }
  }
  const hit = results.find(r => r.id === code && /^\/v\/[a-z0-9]+$/i.test(r.href));
  if (!hit) throw new Error("E_NOT_FOUND: JavDB 搜索未命中 " + code);
  if (!hit.title) throw new Error("E_PARSE: JavDB 缺少标题");
  const assets = [];
  if (/^https:\/\/c\d+\.jdbstatic\.com\/covers\/[\w/-]+\.jpg$/i.test(hit.cover))
    assets.push({ kind: "poster", url: hit.cover, referer: url });
  return {
    dvdId, title: hit.title, studio: "HEYZO",
    releaseDate: /^\d{4}-\d{2}-\d{2}$/.test(hit.date) ? hit.date : null,
    rating: hit.score > 0 && hit.score <= 5 ? hit.score : null,
    assets
  };
};
