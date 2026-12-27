// ==UserScript==
// @id          heyzo-javmenu
// @name        HEYZO · JavMenu（脚本）
// @version     1.0.0
// @author      media-studio
// @description 按 HEYZO 番号直达详情，核对资料卡，提取标题、演员、日期、时长、系列、类别与封面
// @sourceType  scraper
// @apiVersion  1
// @supports    heyzo
// @domain      javmenu.com
// @permission  http
// @priority    10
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
      throw new Error("E_BLOCKED: JavMenu 访问受限");
    if (status < 200 || status >= 300) throw new Error("E_NETWORK: HTTP " + status);
    if (!body || !body.trim()) throw new Error("E_NOT_FOUND: JavMenu 空页面");
    return body;
  }

  const url = "https://javmenu.com/zh/" + code;
  const html = get(url);
  const select = selector => ctx.html.select(html, selector);
  const names = selector => [...new Set(select(selector).map(n => n.text.trim()).filter(Boolean))];

  // 无记录时仍会返回 200 及请求的 canonical，必须验证影片资料里的番号。
  const ids = select(".left-wrapper .card-body > .code");
  if (ids.length !== 1 || ids[0].text.replace(/\s/g, "").replace(/^番号[:：]/, "").toUpperCase() !== code)
    throw new Error("E_NOT_FOUND: JavMenu 资料卡未命中 " + code);

  const heading = select("h1.display-5 strong")[0];
  const title = (heading ? heading.text : "").replace(/免费AV在线看\s*$/, "").trim()
    .replace(/&#(?:39|x27);/gi, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  if (!title) throw new Error("E_PARSE: JavMenu 缺少标题");

  const info = names(".left-wrapper .card-body > .d-flex").join("\n");
  const date = /[发發][布佈]于[:：]\s*(\d{4}-\d{2}-\d{2})/.exec(info);
  const length = /时长[:：]\s*(\d+)\s*分钟/.exec(info);
  const cover = select('meta[property="og:image"]')[0]?.attrs.content || "";
  const assets = [];
  if (/^https:\/\/(?:fmtu\.sl2025p\.com\/upload\/vod|c\d+\.jdbstatic\.com\/covers)\/[^?#\s]+\.jpe?g(?:\?.*)?$/i.test(cover))
    assets.push({ kind: "poster", url: cover, referer: url });

  return {
    dvdId, title, titleJa: title, studio: "HEYZO",
    releaseDate: date ? date[1] : null,
    durationMin: length ? Number(length[1]) : null,
    series: names(".left-wrapper .card-body > .series a")[0] || null,
    actresses: names(".left-wrapper .card-body a.actress"),
    genres: names(".left-wrapper .card-body a.genre"),
    assets
  };
};
