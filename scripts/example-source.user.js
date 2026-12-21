// ==UserScript==
// @id          example-source
// @name        示例脚本源
// @version     1.0.0
// @description 离线示例，演示脚本头部与索引生成（域名指向 example.com，仅作书写参考）
// @author      nino-tang
// @domain      www.example.com
// @domain      api.example.com
// @sourceType  scraper
// @apiVersion  1
// @supports    standard
// @permission  http, log
// @priority    10
// @interval    1000
// @mode        primary
// @entry       fetchMovie
// ==/UserScript==
//
// 说明：
//  1. 搜索：GET 搜索页，用 ctx.html.select 取结果，按番号精确比较后才进详情；
//     找不到就 throw new Error("E_NOT_FOUND: ...")，不要拿相似番号的数据充数。
//  2. 详情：GET 详情接口，用 ctx.json.get 取值；缺失字段返回 null 即可。
//  3. 图片：放进返回值的 assets，或调用 ctx.assets.add({ kind, url })。
//  4. 只有 @domain 声明过的域名才能发请求；沙箱里没有 fetch / require / process。

(function () {
  "use strict";

  function normalizeId(value) {
    return String(value === null || value === undefined ? "" : value)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  }

  function requireText(value, name) {
    if (typeof value !== "string" || value.length === 0) {
      throw new Error("E_PARSE: 详情缺少 " + name);
    }
    return value;
  }

  function fetchMovie(ctx, input) {
    var dvdId = input && input.dvdId ? String(input.dvdId) : "";
    if (!dvdId) {
      throw new Error("E_INVALID_ARGUMENT: 缺少 dvdId");
    }

    ctx.log.info("搜索番号", dvdId);
    var search = ctx.http.get(
      "https://www.example.com/search?q=" + encodeURIComponent(dvdId),
      { timeoutMs: 8000 }
    );
    if (search.status !== 200) {
      throw new Error("E_NOT_FOUND: 搜索页返回 HTTP " + search.status);
    }

    var links = ctx.html.select(search.body, ".item .title");
    var matched = null;
    for (var i = 0; i < links.length; i += 1) {
      if (normalizeId(links[i].text) === normalizeId(dvdId)) {
        matched = links[i];
        break;
      }
    }
    if (!matched) {
      throw new Error("E_NOT_FOUND: 没有与 " + dvdId + " 精确匹配的条目");
    }
    var href = matched.attrs && matched.attrs.href ? matched.attrs.href : "";
    if (href.indexOf("/v/") !== 0) {
      throw new Error("E_PARSE: 搜索结果缺少详情链接");
    }

    var detail = ctx.http.get(
      "https://api.example.com/v1/movies/" + encodeURIComponent(dvdId),
      { timeoutMs: 8000 }
    );
    if (detail.status === 404) {
      throw new Error("E_NOT_FOUND: 详情接口没有 " + dvdId);
    }
    if (detail.status !== 200) {
      throw new Error("E_NETWORK: 详情接口返回 HTTP " + detail.status);
    }

    var data = JSON.parse(detail.body);
    var title = requireText(ctx.json.get(data, "title"), "title");
    var poster = ctx.json.get(data, ["poster", "url"]);
    if (poster) {
      ctx.assets.add({ kind: "poster", url: poster, label: "poster" });
    }

    return {
      dvdId: dvdId,
      title: title,
      titleZh: ctx.json.get(data, "titleZh"),
      releaseDate: ctx.json.get(data, "releaseDate"),
      durationMin: ctx.json.get(data, "durationMin"),
      studio: ctx.json.get(data, "studio"),
      rating: ctx.json.get(data, "rating"),
      actresses: ctx.json.get(data, "actresses"),
      genres: ctx.json.get(data, "genres")
    };
  }

  globalThis.fetchMovie = fetchMovie;
})();