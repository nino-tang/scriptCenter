// ==UserScript==
// @id javdb-script
// @name JavDB（脚本）
// @version 1.0.0
// @author media-studio
// @description JavDB 刮削源脚本：由 mediaStudio 内置 JavDB 适配器抽出，支持搜索页精确匹配番号并解析详情页
// @sourceType scraper
// @apiVersion 1
// @supports standard,fc2
// @domain javdb.com
// @permission http
// @priority 10
// @interval 2000
// @mode primary
// @entry fetchMovie
// ==/UserScript==
//
// 说明：
//  1. 由 crates/scrape/src/sources/javdb.rs（内置 JavDB 适配器）抽出，保持搜索、番号匹配、
//     详情解析与资产顺序一致；id 使用 javdb-script 以避免与内置源 javdb 冲突（内置 ID 受保护）。
//  2. 搜索页按番号精确比较（只保留字母数字并大写，IPX-535 / ipx535 / ipx_535 等价），
//     相似番号不命中，直接 E_NOT_FOUND。
//  3. 只使用 ctx（http / html / log），不碰 fetch / XMLHttpRequest / require / process / console。
//  4. 读取 ctx.config.mirrors[0] 作为站点根地址、ctx.config.referer 作为首选 Referer，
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

  function extractLeadingInt(text) {
    var match = /^\s*([0-9]+)/.exec(String(text || ""));
    if (!match) {
      return null;
    }
    var value = parseInt(match[1], 10);
    return isNaN(value) ? null : value;
  }

  function extractLeadingFloat(text) {
    var match = /^\s*([0-9]+(?:\.[0-9]+)?)/.exec(String(text || ""));
    if (!match) {
      return null;
    }
    var value = parseFloat(match[1]);
    return isNaN(value) ? null : value;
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

  function request(url, referer, stage) {
    var headers = {};
    if (referer) {
      headers.Referer = referer;
    }
    var resp = ctx.http.get(url, { headers: headers, timeoutMs: 15000 });
    if (resp.status === 404) {
      throw new Error("E_NOT_FOUND: JavDB " + stage + "返回 HTTP 404");
    }
    if (resp.status === 403 || resp.status === 429) {
      throw new Error("E_BLOCKED: JavDB " + stage + "返回 HTTP " + resp.status);
    }
    if (resp.status < 200 || resp.status >= 300) {
      throw new Error("E_NETWORK: JavDB " + stage + "返回 HTTP " + resp.status);
    }
    return resp;
  }

  function findDetailPath(html, dvdId) {
    var target = normalizeId(dvdId);
    if (!target) {
      return null;
    }
    var links = ctx.html.select(html, 'div.item a.box[href^="/v/"]');
    var titles = ctx.html.select(html, "div.item .video-title strong");
    if (links.length === titles.length) {
      for (var i = 0; i < links.length; i += 1) {
        if (normalizeId(titles[i].text) === target) {
          var href = links[i].attrs && links[i].attrs.href ? trim(links[i].attrs.href) : "";
          if (href) {
            return href;
          }
        }
      }
      return null;
    }
    // 兜底：条目结构不齐时按 div.item 分块配对，避免数组错位。
    var chunks = html.split(/<div[^>]*class="[^"]*\bitem\b[^"]*"[^>]*>/i);
    for (var j = 1; j < chunks.length; j += 1) {
      var chunk = chunks[j];
      var idMatch = /<strong[^>]*>([\s\S]*?)<\/strong>/i.exec(chunk);
      if (!idMatch || normalizeId(stripTags(idMatch[1])) !== target) {
        continue;
      }
      var hrefMatch = /href="(\/v\/[^"]+)"/i.exec(chunk);
      if (hrefMatch) {
        return hrefMatch[1];
      }
    }
    return null;
  }

  function findCover(html) {
    var covers = ctx.html.select(html, "img.video-cover");
    var fallback = "";
    for (var i = 0; i < covers.length; i += 1) {
      var attrs = covers[i].attrs || {};
      var src = attrs.src ? trim(attrs.src) : "";
      if (!src) {
        continue;
      }
      if (attrs["data-movie-detail-target"] === "cover") {
        return src;
      }
      if (!fallback) {
        fallback = src;
      }
    }
    return fallback;
  }

  function uniqueTexts(nodes) {
    var seen = {};
    var out = [];
    for (var i = 0; i < nodes.length; i += 1) {
      var text = trim(nodes[i].text);
      if (!text || seen["$" + text]) {
        continue;
      }
      seen["$" + text] = true;
      out.push(text);
    }
    return out;
  }

  function parseDetail(html, detailUrl, inputDvdId) {
    var titleNodes = ctx.html.select(html, "h2.title.is-4 strong.current-title");
    var title = titleNodes.length > 0 ? trim(titleNodes[0].text) : "";
    if (!title) {
      throw new Error("E_PARSE: JavDB 详情页缺少标题");
    }

    var labels = ctx.html.select(html, "nav.panel.movie-panel-info div.panel-block > strong");
    var values = ctx.html.select(html, "nav.panel.movie-panel-info div.panel-block > span.value");
    var pairCount = Math.min(labels.length, values.length);
    if (labels.length !== values.length) {
      ctx.log.warn("JavDB 面板标签与值数量不一致", labels.length, values.length);
    }

    var fields = {
      dvdId: "",
      releaseText: "",
      durationText: "",
      director: "",
      studio: "",
      series: "",
      ratingText: ""
    };
    for (var i = 0; i < pairCount; i += 1) {
      var label = trim(labels[i].text).replace(/[:：]+$/, "").trim();
      var value = trim(values[i].text);
      switch (label) {
        case "番號":
        case "番号":
          fields.dvdId = value;
          break;
        case "日期":
          fields.releaseText = value;
          break;
        case "時長":
        case "时长":
          fields.durationText = value;
          break;
        case "導演":
        case "导演":
          fields.director = value;
          break;
        case "片商":
          fields.studio = value;
          break;
        case "系列":
          fields.series = value;
          break;
        case "評分":
        case "评分":
          fields.ratingText = value;
          break;
        default:
          break;
      }
    }

    var genreNodes = ctx.html.select(
      html,
      'nav.panel.movie-panel-info span.value a[href^="/tags"]'
    );
    var actressNodes = ctx.html.select(html, "nav.panel.movie-panel-info a.actor-female");

    var assets = [];
    var cover = findCover(html);
    if (cover) {
      assets.push({
        kind: "fanart",
        url: cover,
        referer: detailUrl,
        filename: "fanart.jpg",
        order: 0
      });
    }

    var tiles = ctx.html.select(html, "div.tile-images.preview-images a.tile-item[href]");
    var seenUrls = {};
    var stillCount = 0;
    for (var t = 0; t < tiles.length && stillCount < 20; t += 1) {
      var href = tiles[t].attrs && tiles[t].attrs.href ? trim(tiles[t].attrs.href) : "";
      if (!href || seenUrls["$" + href]) {
        continue;
      }
      seenUrls["$" + href] = true;
      var order = stillCount;
      var suffix = order + 1 < 10 ? "0" + (order + 1) : String(order + 1);
      assets.push({
        kind: "still",
        url: href,
        referer: detailUrl,
        filename: "thumb-" + suffix + ".jpg",
        order: order
      });
      stillCount += 1;
    }

    var dvdId = trim(fields.dvdId) || inputDvdId;
    return {
      dvdId: dvdId || null,
      title: title,
      releaseDate: extractDate(fields.releaseText),
      durationMin: extractLeadingInt(fields.durationText),
      director: trim(fields.director) || null,
      studio: trim(fields.studio) || null,
      series: trim(fields.series) || null,
      rating: extractLeadingFloat(fields.ratingText),
      actresses: uniqueTexts(actressNodes),
      genres: uniqueTexts(genreNodes),
      assets: assets
    };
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
    ctx.log.info("JavDB 搜索番号", dvdId);
    var search = request(searchUrl, referer, "搜索页");
    var path = findDetailPath(search.body, dvdId);
    if (!path) {
      throw new Error("E_NOT_FOUND: JavDB 搜索无命中：" + dvdId);
    }

    var detailUrl = base + (path.charAt(0) === "/" ? path : "/" + path);
    var detailReferer = configured || searchUrl;
    var detail = request(detailUrl, detailReferer, "详情页");
    return parseDetail(detail.body, detailUrl, dvdId);
  }

  globalThis.fetchMovie = fetchMovie;
})();