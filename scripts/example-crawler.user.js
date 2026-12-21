// ==UserScript==
// @id example-crawler
// @name 示例爬虫源（离线样例）
// @version 1.0.0
// @author media-studio
// @description 示例爬虫脚本源（离线样例），演示脚本头部与 ctx 沙箱 API
// @sourceType scraper
// @apiVersion 1
// @supports standard
// @domain www.example.com
// @domain api.example.com
// @permission http
// @priority 10
// @interval 1000
// @mode primary
// @entry fetchMovie
// ==/UserScript==
//
// 本文件是 mediaStudio 导入向导模板 crawler.user.js 的副本（仅头部补了 @id / @description）。
// 模板说明（T18 crawler.user.js 的权威内容，离线样例见 crates/scripts/tests/source_offline.rs）：
//  1. 搜索：GET 站点搜索页，用 ctx.html.select 取结果链接，按番号「精确」比较后
//     才进详情——宁可 E_NOT_FOUND，也不要把相似番号的数据当成命中。
//  2. 详情：GET JSON 接口，用 ctx.json.get 取字段；缺失字段返回 null 即可，
//     宿主会跳过 null，不会覆盖已有有效值。
//  3. 图片：ctx.assets.add 登记的图片会并入 RawMovie.assets；也可以直接把
//     { kind, url, referer } 放进返回值的 assets 数组。
//  4. 错误：throw new Error("E_XXX: 说明")；宿主只认前缀，未知前缀归为 E_SCRIPT。
//  5. 安全：没有 fetch / XMLHttpRequest / require / process / console，所有网络
//     请求都必须走 ctx.http，且只能在 @domain 声明的域名内。

(function () {
  "use strict";

  function normalizeId(value) {
    var text = String(value === null || value === undefined ? "" : value).toLowerCase();
    // 前导零保留：MBD-016 与 MBD-16 不是同一个番号。
    return text.replace(/[^a-z0-9]/g, "");
  }

  function sameId(candidate, expected) {
    var got = normalizeId(candidate);
    var want = normalizeId(expected);
    if (!got || !want) {
      return false;
    }
    if (got === want) {
      return true;
    }
    var wantParts = /^([a-z]+)([0-9]+)$/.exec(want);
    if (!wantParts || wantParts[2].charAt(0) === "0") {
      // 目标显式写了前导零（MBD-016）时必须零位完全一致。
      return false;
    }
    var gotParts = /^([a-z]+)([0-9]+)$/.exec(got);
    if (!gotParts || gotParts[1] !== wantParts[1]) {
      return false;
    }
    // 目标未写前导零（SSIS-1）时兼容站点补零写法（SSIS-001）。
    return gotParts[2].replace(/^0+/, "") === wantParts[2].replace(/^0+/, "");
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
      { headers: { "User-Agent": "media-studio/1.0" }, timeoutMs: 8000 }
    );
    if (search.status !== 200) {
      throw new Error("E_NOT_FOUND: 搜索页返回 HTTP " + search.status);
    }

    var links = ctx.html.select(search.body, ".item .title");
    var matched = null;
    for (var i = 0; i < links.length; i += 1) {
      if (sameId(links[i].text, dvdId)) {
        matched = links[i];
        break;
      }
    }
    if (!matched) {
      throw new Error("E_NOT_FOUND: 搜索页没有与 " + dvdId + " 精确匹配的条目");
    }
    var href = matched.attrs && matched.attrs.href ? matched.attrs.href : "";
    if (href.indexOf("/v/") !== 0) {
      throw new Error("E_PARSE: 搜索结果缺少详情链接（href=" + href + "）");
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

    var data = null;
    try {
      data = JSON.parse(detail.body);
    } catch (error) {
      throw new Error("E_PARSE: 详情接口不是合法 JSON");
    }

    var title = requireText(ctx.json.get(data, "title"), "title");
    // json.get 的路径是「段数组」：对象键逐段下钻，数组用数字下标。
    var poster = ctx.json.get(data, ["poster", "url"]);
    var stills = ctx.json.get(data, "stills") || [];

    if (poster) {
      ctx.assets.add({ kind: "poster", url: poster, label: "poster" });
    }

    var assets = [];
    for (var j = 0; j < stills.length; j += 1) {
      assets.push({ kind: "still", url: stills[j], order: j });
    }

    return {
      dvdId: dvdId,
      title: title,
      titleZh: ctx.json.get(data, "titleZh"),
      releaseDate: ctx.json.get(data, "releaseDate"),
      durationMin: ctx.json.get(data, "durationMin"),
      studio: ctx.json.get(data, "studio"),
      label: ctx.json.get(data, "label"),
      series: ctx.json.get(data, "series"),
      rating: ctx.json.get(data, "rating"),
      actresses: ctx.json.get(data, "actresses"),
      genres: ctx.json.get(data, "genres"),
      assets: assets
    };
  }

  globalThis.fetchMovie = fetchMovie;
})();