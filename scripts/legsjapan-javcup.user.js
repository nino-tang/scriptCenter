// ==UserScript==
// @id          legsjapan-javcup
// @name        LEGSJAPAN · JavCup（脚本）
// @version     1.0.0
// @author      media-studio
// @description LEGSJAPAN 多资源刮削：JavCup 搜索下划线番号（LEGSJAPAN_909）并解析详情页演出者与系列
// @sourceType  scraper
// @apiVersion  1
// @supports    legs_japan
// @domain      javcup.com
// @permission  http, log
// @priority    40
// @interval    2000
// @mode        fill
// @entry       fetchMovie
// ==/UserScript==
//
// 说明：
//  1. JavCup 站内番号统一写成下划线形式（LEGSJAPAN_909），搜索需传 legsjapan_909；
//     搜索结果按 /movie/{CODE} 链接的规范化番号精确比较（LEGSJAPAN_909 == LEGSJAPAN-909）。
//  2. 详情页取标题、演出者（div.model-item）、系列（a.series）；该站「片長 / 商品發售日」
//     对 LEGSJAPAN 条目为占位值（02:00:00 / 2020-01-01），故意不输出，避免覆盖 JavDB 的日期。

(function () {
  "use strict";

  var BASE = "https://javcup.com";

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
      throw new Error("E_NOT_FOUND: JavCup " + stage + "返回 HTTP " + status);
    }
    if (status === 403 || status === 429) {
      throw new Error("E_BLOCKED: JavCup " + stage + "返回 HTTP " + status);
    }
    if (status < 200 || status >= 300) {
      throw new Error("E_NETWORK: JavCup " + stage + "返回 HTTP " + status);
    }
    if (looksBlocked(resp.body)) {
      throw new Error("E_BLOCKED: JavCup " + stage + "触发人机验证");
    }
    return resp;
  }

  function findMovieCode(html, target) {
    var codeRe = /href="\/movie\/([A-Za-z0-9_-]+)"/gi;
    var match;
    while ((match = codeRe.exec(String(html || "")))) {
      var code = match[1];
      if (normalizeId(code) === target) {
        return code;
      }
    }
    return null;
  }

  function findInfoBlock(html) {
    var start = html.search(/<div[^>]*class="[^"]*movie-detail-container[^"]*"[^>]*>/i);
    var scope = start >= 0 ? html.slice(start) : html;
    var infoMatch = /<ul[^>]*class="[^"]*information[^"]*"[^>]*>([\s\S]*?)<\/ul>/i.exec(scope);
    return infoMatch ? infoMatch[1] : scope;
  }

  function parseActresses(infoHtml) {
    var out = [];
    var liRe = /<li[^>]*>([\s\S]*?)<\/li>/gi;
    var liMatch;
    while ((liMatch = liRe.exec(infoHtml))) {
      if (liMatch[1].indexOf("演出者") < 0) {
        continue;
      }
      var linkRe = /<a[^>]*class="[^"]*model[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
      var linkMatch;
      while ((linkMatch = linkRe.exec(liMatch[1]))) {
        var spanMatch = /<span[^>]*>([\s\S]*?)<\/span>/i.exec(linkMatch[1]);
        var name = spanMatch ? stripTags(spanMatch[1]) : stripTags(linkMatch[1]);
        if (name && out.indexOf(name) < 0) {
          out.push(name);
        }
      }
      break;
    }
    return out;
  }

  function parseDetail(html, code, dvdId) {
    var titleMatch = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
    var title = titleMatch ? stripTags(titleMatch[1]) : "";
    if (!title) {
      return null;
    }
    var infoHtml = findInfoBlock(html);
    var seriesMatch = /<a[^>]*class="[^"]*series[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(infoHtml);
    var series = seriesMatch ? stripTags(seriesMatch[1]) : "";

    return {
      dvdId: dvdId,
      title: title,
      series: series || null,
      actresses: parseActresses(infoHtml),
      assets: []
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
    var target = normalizeId(dvdId);
    var searchUrl = BASE + "/search?q=" + encodeURIComponent("LEGSJAPAN_" + digits);
    ctx.log.info("LEGSJAPAN / JavCup 搜索番号", dvdId);
    var search = request(searchUrl, BASE + "/", "搜索页");
    var code = findMovieCode(search.body, target);
    if (!code) {
      throw new Error("E_NOT_FOUND: JavCup 搜索无精确命中：" + dvdId);
    }

    var detailUrl = BASE + "/movie/" + encodeURIComponent(code);
    var detail = request(detailUrl, searchUrl, "详情页");
    var parsed = parseDetail(detail.body, code, dvdId);
    if (!parsed) {
      throw new Error("E_PARSE: JavCup 详情页缺少标题");
    }
    return parsed;
  }

  globalThis.fetchMovie = fetchMovie;
})();