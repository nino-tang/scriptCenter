// ==UserScript==
// @id          legsjapan-ggjav
// @name        LEGSJAPAN · GGJAV（脚本）
// @version     1.0.0
// @author      media-studio
// @description LEGSJAPAN 多资源刮削：GGJAV 搜索 Legs-Japan 番号并校验详情页番號，取中文女优名、类别与封面图
// @sourceType  scraper
// @apiVersion  1
// @supports    legs_japan
// @domain      ggjav.com
// @permission  http, log
// @priority    30
// @interval    2000
// @mode        fill
// @entry       fetchMovie
// ==/UserScript==
//
// 说明：
//  1. 搜索页 /main/search?string=legsjapan-909 的结果标题为 "Legs-Japan 909 羽田真里"，
//     不含独立番号字段，因此按标题里的 "Legs[- ]Japan NNN" 提取番号并精确比较数字（带前导零严格）。
//  2. 详情页 /main/video?id=10529 用 div.video_number（LEGSJAPAN_909）做二次精确校验，
//     再取女优、类别与 og:image 封面；该站的标题会把女优名重复多次，输出前合并连续重复词。

(function () {
  "use strict";

  var BASE = "https://ggjav.com";

  function trim(value) {
    return String(value === null || value === undefined ? "" : value).trim();
  }

  function decodeEntities(text) {
    return String(text)
      .replace(/&nbsp;/gi, " ")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, hex) {
        return String.fromCodePoint(parseInt(hex, 16));
      })
      .replace(/&#([0-9]+);/g, function (_, num) {
        return String.fromCodePoint(parseInt(num, 10));
      })
      .replace(/&amp;/gi, "&");
  }

  function stripTags(html) {
    return trim(decodeEntities(String(html).replace(/<[^>]*>/g, "")));
  }

  function normalizeId(value) {
    return String(value === null || value === undefined ? "" : value)
      .replace(/[^0-9A-Za-z]/g, "")
      .toUpperCase();
  }

  function splitDigits(dvdId) {
    var text = trim(dvdId);
    var match = /^LEGS[\s._-]*JAPAN[\s._-]*(\d{3,4})$/i.exec(text);
    return match ? match[1] : null;
  }

  function uniqueTexts(items) {
    var out = [];
    for (var i = 0; i < items.length; i += 1) {
      var text = trim(items[i]);
      if (text && out.indexOf(text) < 0) {
        out.push(text);
      }
    }
    return out;
  }

  function collapseRepeatedWords(text) {
    var tokens = trim(text).split(/\s+/);
    var out = [];
    for (var i = 0; i < tokens.length; i += 1) {
      if (tokens[i] && (i === 0 || tokens[i] !== tokens[i - 1])) {
        out.push(tokens[i]);
      }
    }
    return out.join(" ");
  }

  function resolveUrl(url, base) {
    var text = trim(url);
    if (!text) {
      return "";
    }
    if (text.indexOf("//") === 0) {
      return "https:" + text;
    }
    if (text.indexOf("/") === 0) {
      return (base || BASE).replace(/\/+$/, "") + text;
    }
    return text;
  }

  function looksBlocked(body) {
    var text = String(body || "");
    return text.indexOf("Just a moment") >= 0 || text.indexOf("cf-challenge") >= 0;
  }

  function request(url, referer, stage) {
    var headers = {};
    if (referer) {
      headers.Referer = referer;
    }
    var resp = ctx.http.get(url, { headers: headers, timeoutMs: 9000 });
    var status = resp && typeof resp.status === "number" ? resp.status : 0;
    if (status === 404 || status === 410) {
      throw new Error("E_NOT_FOUND: GGJAV " + stage + "返回 HTTP " + status);
    }
    if (status === 403 || status === 429) {
      throw new Error("E_BLOCKED: GGJAV " + stage + "返回 HTTP " + status);
    }
    if (status < 200 || status >= 300) {
      throw new Error("E_NETWORK: GGJAV " + stage + "返回 HTTP " + status);
    }
    if (looksBlocked(resp.body)) {
      throw new Error("E_BLOCKED: GGJAV " + stage + "触发人机验证");
    }
    return resp;
  }

  function findSearchItem(html, digits) {
    var chunks = String(html || "").split(/<div[^>]*class="columns[^"]*\bitem\b[^"]*"[^>]*>/i);
    for (var i = 1; i < chunks.length; i += 1) {
      var chunk = chunks[i];
      var hrefMatch = /href="\/main\/video\?id=(\d+)"/i.exec(chunk);
      if (!hrefMatch) {
        continue;
      }
      var titleMatch = /<div[^>]*class="[^"]*item_title[^"]*"[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i.exec(chunk);
      if (!titleMatch) {
        continue;
      }
      var title = stripTags(titleMatch[1]);
      var numMatch = /^\s*Legs[\s._-]*Japan[\s._-]*(\d{3,4})\b/i.exec(title);
      if (!numMatch || numMatch[1] !== digits) {
        continue;
      }
      return { videoId: hrefMatch[1], searchTitle: title };
    }
    return null;
  }

  function parseDetail(html, searchTitle, dvdId) {
    var numberMatch = /<div[^>]*class="[^"]*video_number[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(html);
    if (!numberMatch) {
      return null;
    }
    var siteCode = stripTags(numberMatch[1]);
    if (normalizeId(siteCode) !== normalizeId(dvdId)) {
      return null;
    }

    var titleMatch = /<h2[^>]*class="[^"]*title_text[^"]*"[^>]*>([\s\S]*?)<\/h2>/i.exec(html);
    var title = titleMatch ? collapseRepeatedWords(stripTags(titleMatch[1])) : searchTitle;

    var actresses = [];
    var modelRe = /<div[^>]*class="[^"]*model_name[^"]*"[^>]*>([\s\S]*?)<\/div>/gi;
    var modelMatch;
    while ((modelMatch = modelRe.exec(html))) {
      var name = stripTags(modelMatch[1]);
      if (name && actresses.indexOf(name) < 0) {
        actresses.push(name);
      }
    }

    var genres = [];
    var ctgRe = /<a[^>]*class="[^"]*ctg_tag[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
    var ctgMatch;
    while ((ctgMatch = ctgRe.exec(html))) {
      var genre = stripTags(ctgMatch[1]);
      if (genre && genres.indexOf(genre) < 0) {
        genres.push(genre);
      }
    }

    var cover = "";
    var ogRe = /<meta[^>]*>/gi;
    var ogMatch;
    while ((ogMatch = ogRe.exec(html))) {
      var tag = ogMatch[0];
      if (/property="og:image"/i.test(tag)) {
        var contentMatch = /content="([^"]+)"/i.exec(tag);
        if (contentMatch) {
          cover = resolveUrl(contentMatch[1]);
          break;
        }
      }
    }

    return {
      dvdId: dvdId,
      title: title || searchTitle,
      studio: null,
      label: null,
      series: null,
      releaseDate: null,
      durationMin: null,
      rating: null,
      actresses: uniqueTexts(actresses),
      genres: uniqueTexts(genres),
      assets: cover
        ? [
            {
              kind: "fanart",
              url: cover,
              filename: "fanart.jpg",
              order: 0
            }
          ]
        : []
    };
  }

  function fetchMovie(ctx, input) {
    var dvdId = input && input.dvdId ? String(input.dvdId) : "";
    if (!dvdId) {
      throw new Error("E_INVALID_ARGUMENT: 缺少 dvdId");
    }
    var digits = splitDigits(dvdId);
    if (!digits) {
      throw new Error("E_INVALID_ARGUMENT: 不支持的番号格式：" + dvdId);
    }

    var searchUrl = BASE + "/main/search?string=" + encodeURIComponent("legsjapan-" + digits);
    ctx.log.info("LEGSJAPAN / GGJAV 搜索番号", dvdId);
    var search = request(searchUrl, BASE + "/", "搜索页");
    var item = findSearchItem(search.body, digits);
    if (!item) {
      throw new Error("E_NOT_FOUND: GGJAV 搜索无精确命中：" + dvdId);
    }

    var detailUrl = BASE + "/main/video?id=" + encodeURIComponent(item.videoId);
    var detail = request(detailUrl, searchUrl, "详情页");
    var parsed = parseDetail(detail.body, item.searchTitle, dvdId);
    if (!parsed) {
      throw new Error("E_NOT_FOUND: GGJAV 详情页番號校验失败：" + dvdId);
    }
    var referer = detail.url ? String(detail.url) : detailUrl;
    for (var i = 0; i < parsed.assets.length; i += 1) {
      parsed.assets[i].referer = referer;
    }
    parsed.dvdId = dvdId;
    return parsed;
  }

  globalThis.fetchMovie = fetchMovie;
})();