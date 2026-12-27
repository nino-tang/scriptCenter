// ==UserScript==
// @id          heyzo-ggjav
// @name        HEYZO · GGJAV（脚本）
// @version     1.0.0
// @author      media-studio
// @description 按 HEYZO 番号搜索并复核详情页，提取标题、演员、类别和封面
// @sourceType  scraper
// @apiVersion  1
// @supports    heyzo
// @domain      ggjav.com
// @permission  http
// @priority    20
// @interval    2000
// @mode        primary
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
      throw new Error("E_BLOCKED: GGJAV 访问受限");
    if (status < 200 || status >= 300) throw new Error("E_NETWORK: HTTP " + status);
    if (!body || !body.trim()) throw new Error("E_NOT_FOUND: GGJAV 空页面");
    return body;
  }

  const base = "https://ggjav.com";
  const search = get(base + "/main/search?string=" + code.toLowerCase());
  const links = ctx.html.select(search, ".columns.item .item_title a");
  const item = links.find(n => /^\/main\/video\?id=\d+$/.test(n.attrs.href) &&
    n.text.trim().split(/\s+/)[0].toUpperCase() === code);
  if (!item) throw new Error("E_NOT_FOUND: GGJAV 搜索未命中 " + code);

  const url = base + item.attrs.href;
  const html = get(url);
  const select = selector => ctx.html.select(html, selector);
  const names = selector => [...new Set(select(selector).map(n => n.text.trim()).filter(Boolean))];
  const ids = select(".meta_block .video_number");
  if (ids.length !== 1 || ids[0].text.trim().toUpperCase() !== code)
    throw new Error("E_NOT_FOUND: GGJAV 详情番号不符");

  const heading = select("h2.title_text")[0]?.text.trim() || "";
  const words = heading.split(/\s+/);
  if (words.shift().toUpperCase() !== code) throw new Error("E_NOT_FOUND: GGJAV 标题番号不符");
  const actresses = names(".meta_block .model_name");
  // 详情标题常在末尾追加多次演员名，保留至少一个非空词。
  while (words.length > 1 && actresses.includes(words[words.length - 1])) words.pop();
  const title = words.join(" ");
  if (!title) throw new Error("E_PARSE: GGJAV 缺少标题");

  const cover = select('meta[property="og:image"]')[0]?.attrs.content || "";
  const assets = [];
  if (/^https:\/\/cdn-\d+\.ggjav\.com\/media\/video\/large_\d+\.jpg$/.test(cover)
      && cover.endsWith("/large_" + item.attrs.href.split("=")[1] + ".jpg"))
    assets.push({ kind: "poster", url: cover, referer: url });
  return { dvdId, title, studio: "HEYZO", actresses, genres: names(".meta_block a.ctg_tag"), assets };
};
