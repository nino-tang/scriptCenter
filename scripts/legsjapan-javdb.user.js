// ==UserScript==
// @id          legsjapan-javdb
// @name        LEGSJAPAN · JavDB（脚本）
// @version     1.0.0
// @author      media-studio
// @description LEGSJAPAN 多资源刮削：JavDB 搜索页按番号精确匹配，取中文标题、发行日期、评分与封面图
// @sourceType  scraper
// @apiVersion  1
// @supports    legs_japan
// @domain      javdb.com
// @permission  http, log
// @priority    10
// @interval    2000
// @mode        primary
// @entry       fetchMovie
// ==/UserScript==
//
// 说明：
//  1. LEGSJAPAN 的 JavDB 详情页未登录会 302 到 /login，因此只用一次搜索页请求：
//     在 div.item 中精确比对 .video-title strong（如 legsjapan-909）后读取
//     title / 日期 / 评分 / 封面；相似番号（legsjapan-999、legsjapan-989 等）绝不命中。
//  2. 其它字段（女优、类别、系列、官方图集等）由 legsjapan-official / legsjapan-ggjav /
//     legsjapan-javcup 补全源并行合并，本脚本保持单请求以保证 10s 超时内稳定返回。
//  3. 支持 ctx.config.mirrors[0] 自定义站点根、ctx.config.referer 自定义 Referer；
//     自定义镜像域名需自行加入 @domain。

(function () {
  "use strict";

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

  function extractDate(text) {
    var match = /[0-9]{4}-[0-9]{2}-[0-9]{2}/.exec(String(text || ""));
    return match ? match[0] : null;
  }

  function extractLeadingFloat(text) {
    var match = /^\s*([0-9]+(?:\.[0-9]+)?)/.exec(String(text || ""));
    if (!match) {
      return null;
    }
    var value = parseFloat(match[1]);
    return isNaN(value) ? null : value;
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
      return (base || "https://javdb.com").replace(/\/+$/, "") + text;
    }
    return text;
  }

  function sourceBase() {
    var cfg = ctx.config || {};
    var mirrors = cfg.mirrors;
    if (mirrors && typeof mirrors.length === "number" && mirrors.length > 0) {
      var first = mirrors[0];
      if (typeof first === "string" && trim(first)) {
        return trim(first).replace(/\/+$/, "");
      }
    }
    return "https://javdb.com";
  }

  function configuredReferer() {
    var cfg = ctx.config || {};
    if (typeof cfg.referer === "string" && trim(cfg.referer)) {
      return trim(cfg.referer);
    }
    return "";
  }

  function looksBlocked(body) {
    var text = String(body || "");
    return text.indexOf("Just a moment") >= 0 || text.indexOf("cf-challenge") >= 0;
  }

  function request(url, referer) {
    var headers = {};
    if (referer) {
      headers.Referer = referer;
    }
    var resp = ctx.http.get(url, { headers: headers, timeoutMs: 8000 });
    var status = resp && typeof resp.status === "number" ? resp.status : 0;
    if (status === 404) {
      throw new Error("E_NOT_FOUND: JavDB 搜索页返回 HTTP 404");
    }
    if (status === 403 || status === 429) {
      throw new Error("E_BLOCKED: JavDB 搜索页返回 HTTP " + status);
    }
    if (status < 200 || status >= 300) {
      throw new Error("E_NETWORK: JavDB 搜索页返回 HTTP " + status);
    }
    var finalUrl = resp && typeof resp.url === "string" ? resp.url : "";
    if (finalUrl.indexOf("/login") >= 0 || String(resp.body).indexOf("登入 | JavDB") >= 0) {
      throw new Error("E_BLOCKED: JavDB 搜索需要登录（未登录会被重定向到 /login）");
    }
    if (looksBlocked(resp.body)) {
      throw new Error("E_BLOCKED: JavDB 搜索页触发人机验证");
    }
    return resp;
  }

  function cleanSearchTitle(rawTitle, strongId, dvdId) {
    var candidate = trim(strongId) || trim(dvdId);
    var title = trim(rawTitle);
    if (!title) {
      return "";
    }
    var escaped = candidate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    title = title.replace(new RegExp("^\\s*" + escaped + "[\\s._-]*", "i"), "");
    return trim(title);
  }

  function findSearchItem(html, dvdId) {
    var target = normalizeId(dvdId);
    if (!target) {
      return null;
    }
    var chunks = String(html || "").split(/<div[^>]*class="[^"]*\bitem\b[^"]*"[^>]*>/i);
    for (var i = 1; i < chunks.length; i += 1) {
      var chunk = chunks[i];
      var titleBox = /<div[^>]*class="video-title"[^>]*>\s*<strong[^>]*>([\s\S]*?)<\/strong>([\s\S]*?)<\/div>/i.exec(chunk);
      if (!titleBox) {
        continue;
      }
      var strongId = stripTags(titleBox[1]);
      if (normalizeId(strongId) !== target) {
        continue;
      }
      var hrefMatch = /<a[^>]*href="(\/v\/[A-Za-z0-9]+)"[^>]*>/i.exec(chunk);
      if (!hrefMatch) {
        continue;
      }
      var anchorTitle = "";
      var anchor = /<a[^>]*class="box"[^>]*>/i.exec(chunk);
      if (anchor) {
        var titleAttr = /title="([^"]*)"/i.exec(anchor[0]);
        if (titleAttr) {
          anchorTitle = stripTags(titleAttr[1]);
        }
      }
      var title = cleanSearchTitle(anchorTitle || stripTags(titleBox[2]), strongId, dvdId);
      if (!title) {
        title = cleanSearchTitle(stripTags(titleBox[1] + " " + titleBox[2]), strongId, dvdId);
      }
      if (!title) {
        continue;
      }

      var scoreBlock = /<div[^>]*class="score"[^>]*>([\s\S]*?)<\/div>/i.exec(chunk);
      var rating = null;
      if (scoreBlock) {
        var scoreText = stripTags(scoreBlock[1]);
        var scoreMatch = /([0-9]+(?:\.[0-9]+)?)\s*分/.exec(scoreText);
        rating = extractLeadingFloat(scoreMatch ? scoreMatch[1] : scoreText);
      }

      var metaBlock = /<div[^>]*class="meta"[^>]*>([\s\S]*?)<\/div>/i.exec(chunk);
      var releaseDate = metaBlock ? extractDate(stripTags(metaBlock[1])) : null;

      var cover = "";
      var coverBlock = /<div[^>]*class="cover[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(chunk);
      if (coverBlock) {
        var imgMatch = /<img[^>]*>/i.exec(coverBlock[1]);
        if (imgMatch) {
          var srcMatch = /src="([^"]+)"/i.exec(imgMatch[0]);
          if (srcMatch) {
            cover = srcMatch[1];
          }
        }
      }

      return {
        path: hrefMatch[1],
        title: title,
        releaseDate: releaseDate,
        rating: rating,
        cover: cover
      };
    }
    return null;
  }

  function fetchMovie(ctx, input) {
    var dvdId = input && input.dvdId ? String(input.dvdId) : "";
    if (!dvdId) {
      throw new Error("E_INVALID_ARGUMENT: 缺少 dvdId");
    }

    var base = sourceBase();
    var configured = configuredReferer();
    var referer = configured || base + "/";
    var searchUrl = base + "/search?q=" + encodeURIComponent(dvdId) + "&f=all";
    ctx.log.info("LEGSJAPAN / JavDB 搜索番号", dvdId);
    var search = request(searchUrl, referer);
    var item = findSearchItem(search.body, dvdId);
    if (!item) {
      throw new Error("E_NOT_FOUND: JavDB 搜索无精确命中：" + dvdId);
    }

    var detailUrl = base + (item.path.charAt(0) === "/" ? item.path : "/" + item.path);
    var cover = resolveUrl(item.cover, base);
    var assets = [];
    if (cover) {
      assets.push({
        kind: "fanart",
        url: cover,
        referer: detailUrl,
        filename: "fanart.jpg",
        order: 0
      });
    }

    return {
      dvdId: dvdId,
      title: item.title,
      titleZh: item.title,
      releaseDate: item.releaseDate,
      rating: item.rating,
      actresses: [],
      genres: [],
      assets: assets
    };
  }

  globalThis.fetchMovie = fetchMovie;
})();