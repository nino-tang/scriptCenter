// ==UserScript==
// @id          fc2-javcup
// @name        FC2 · JavCup（脚本）
// @version     1.0.0
// @author      media-studio
// @description FC2 多资源刮削：JavCup 搜索与详情，取中文标题、发行日期、时长、系列、标签与高清封面
// @sourceType  scraper
// @apiVersion  1
// @supports    fc2
// @domain      javcup.com
// @permission  http, log
// @priority    20
// @interval    2000
// @mode        fill
// @entry       fetchMovie
// ==/UserScript==
//
// 说明：
//  1. 搜索用 FC2-PPV-{数字}，在结果中按 /movie/FC2-PPV-{数字} 精确匹配，再请求详情页。
//  2. 负责补全中文标题（titleZh）、系列 FC2、中文标签与 960x600 高清封面；
//     演出者若为「不明」占位符则忽略，女优交给 fc2-javmenu 的「める」。
//  3. 该站不提供剧照/预览视频；剧照由 fc2-javmenu 提供，备用封面由 fc2-ggjav 提供。

(function () {
  "use strict";

  var BASE = "https://javcup.com";
  var PLACEHOLDER_NAMES = { "不明": true, "未知": true, "unknown": true, "n/a": true, "-": true };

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
    return trim(decodeEntities(String(html).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " "));
  }

  function collapse(text) {
    return trim(String(text || "").replace(/\s+/g, " "));
  }

  function extractDigits(dvdId) {
    var raw = trim(dvdId).toUpperCase();
    var match = /FC2[^0-9]*?(?:PPV)?[^0-9]*([0-9]{4,10})/.exec(raw);
    if (match) {
      return match[1];
    }
    var plain = /^([0-9]{4,10})$/.exec(raw);
    return plain ? plain[1] : "";
  }

  function uniqueNames(values) {
    var seen = {};
    var out = [];
    for (var i = 0; i < values.length; i += 1) {
      var value = collapse(stripTags(values[i]));
      if (!value) {
        continue;
      }
      var key = value.toLowerCase();
      if (PLACEHOLDER_NAMES[key]) {
        continue;
      }
      if (!seen[key]) {
        seen[key] = true;
        out.push(value);
      }
    }
    return out;
  }

  function uniquePlain(values) {
    var seen = {};
    var out = [];
    for (var i = 0; i < values.length; i += 1) {
      var value = collapse(stripTags(values[i]));
      if (!value) {
        continue;
      }
      var key = value.toLowerCase();
      if (!seen[key]) {
        seen[key] = true;
        out.push(value);
      }
    }
    return out;
  }

  function collectMatches(text, regex) {
    var out = [];
    var match;
    regex.lastIndex = 0;
    while ((match = regex.exec(text)) !== null) {
      out.push(match[1]);
    }
    return out;
  }

  function looksBlocked(body) {
    var text = String(body || "");
    return text.indexOf("Just a moment") >= 0 || text.indexOf("cf-challenge") >= 0;
  }

  function request(url, timeoutMs) {
    var resp = ctx.http.get(url, { timeoutMs: timeoutMs });
    var status = resp && typeof resp.status === "number" ? resp.status : 0;
    if (status === 404) {
      throw new Error("E_NOT_FOUND: JavCup 页面返回 HTTP 404");
    }
    if (status === 403 || status === 429) {
      throw new Error("E_BLOCKED: JavCup 页面返回 HTTP " + status);
    }
    if (status < 200 || status >= 300) {
      throw new Error("E_NETWORK: JavCup 页面返回 HTTP " + status);
    }
    if (looksBlocked(resp.body)) {
      throw new Error("E_BLOCKED: JavCup 页面触发人机验证");
    }
    return resp;
  }

  function resolveUrl(url) {
    var text = trim(url);
    if (!text) {
      return "";
    }
    if (text.indexOf("//") === 0) {
      return "https:" + text;
    }
    if (text.charAt(0) === "/") {
      return BASE + text;
    }
    return text;
  }

  function extractDate(text) {
    var match = /([0-9]{4}-[0-9]{2}-[0-9]{2})/.exec(String(text || ""));
    return match ? match[1] : null;
  }

  function parseDurationMin(text) {
    var raw = collapse(text);
    if (!raw) {
      return null;
    }
    var clock = /([0-9]+):([0-9]{2})(?::([0-9]{2}))?/.exec(raw);
    if (clock) {
      var total = parseInt(clock[1], 10) * 60 + parseInt(clock[2], 10);
      if (clock[3]) {
        total += Math.round(parseInt(clock[3], 10) / 60);
      }
      return total > 0 ? total : null;
    }
    var iso = /P(?:([0-9]+)D)?T?(?:([0-9]+)H)?(?:([0-9]+)M)?(?:([0-9]+)S)?/i.exec(raw);
    if (iso && (iso[1] || iso[2] || iso[3] || iso[4])) {
      var minutes = 0;
      if (iso[1]) {
        minutes += parseInt(iso[1], 10) * 1440;
      }
      if (iso[2]) {
        minutes += parseInt(iso[2], 10) * 60;
      }
      if (iso[3]) {
        minutes += parseInt(iso[3], 10);
      }
      if (iso[4]) {
        minutes += Math.round(parseInt(iso[4], 10) / 60);
      }
      return minutes > 0 ? minutes : null;
    }
    var zh = /([0-9]+)\s*(?:分钟|分)/.exec(raw);
    if (zh) {
      var value = parseInt(zh[1], 10);
      return value > 0 ? value : null;
    }
    var en = /([0-9]+)\s*(?:min|mins|minutes)/i.exec(raw);
    if (en) {
      var n = parseInt(en[1], 10);
      return n > 0 ? n : null;
    }
    var digits = /^([0-9]+)$/.exec(raw);
    if (digits) {
      var d = parseInt(digits[1], 10);
      return d > 0 ? d : null;
    }
    return null;
  }

  function cleanTitle(rawTitle, digits) {
    var text = collapse(rawTitle);
    text = text.replace(/^FC2[-_\s]*(?:PPV)?[-_\s]*[0-9]+[\s._-]*/i, "");
    text = collapse(text);
    return text || "FC2-PPV-" + digits;
  }

  function findSearchItem(html, digits) {
    var anchorRegex = /<a\b[^>]*href="\/movie\/FC2-PPV-([0-9]+)"[^>]*>/gi;
    var match;
    while ((match = anchorRegex.exec(html)) !== null) {
      if (match[1] !== digits) {
        continue;
      }
      var tag = match[0];
      var titleAttr = /title="([^"]*)"/i.exec(tag);
      var tail = html.slice(match.index, match.index + 900);
      var imgMatch = /<img\b[^>]*data-src="([^"]+)"/i.exec(tail) || /<img\b[^>]*src="([^"]+)"/i.exec(tail);
      var cover = imgMatch ? resolveUrl(decodeEntities(imgMatch[1])) : "";
      if (cover && cover.indexOf("/assets/images/") >= 0) {
        cover = "";
      }
      var path = "/movie/FC2-PPV-" + match[1];
      var title = titleAttr ? decodeEntities(titleAttr[1]) : "";
      return { path: path, title: title, cover: cover };
    }
    return null;
  }

  function fetchMovie(ctx, input) {
    var dvdId = input && input.dvdId ? String(input.dvdId) : "";
    var digits = extractDigits(dvdId);
    if (!digits) {
      throw new Error("E_INVALID_ARGUMENT: 无法从 dvdId 提取 FC2 番号：" + dvdId);
    }
    var canonical = "FC2-PPV-" + digits;
    var keyword = canonical;
    var searchUrl = BASE + "/search?q=" + encodeURIComponent(keyword);
    ctx.log.info("FC2 / JavCup 搜索", canonical);
    var searchResp = request(searchUrl, 3500);
    var item = findSearchItem(String(searchResp.body || ""), digits);
    if (!item) {
      throw new Error("E_NOT_FOUND: JavCup 搜索无精确命中：" + canonical);
    }

    var detailUrl = BASE + item.path;
    var detailResp = request(detailUrl, 5500);
    var html = String(detailResp.body || "");
    var canonicalLink =
      /<link[^>]*itemProp=["']url["'][^>]*href=["']([^"']+)["']/i.exec(html) ||
      /<link[^>]*href=["']([^"']+)["'][^>]*itemProp=["']url["']/i.exec(html);
    if (canonicalLink && canonicalLink[1].toUpperCase().indexOf(canonical) < 0) {
      throw new Error("E_NOT_FOUND: JavCup 详情页番号不匹配：" + canonicalLink[1]);
    }

    var wrapperIndex = html.indexOf("movie-detail-wrapper");
    var infoBlock = wrapperIndex >= 0 ? html.slice(wrapperIndex, wrapperIndex + 7000) : html;
    var infoUlMatch = /<ul[^>]*class="[^"]*\binformation\b[^"]*"[^>]*>([\s\S]*?)<\/ul>/i.exec(infoBlock);
    var infoUl = infoUlMatch ? infoUlMatch[1] : infoBlock;

    if (!infoUlMatch || html.indexOf("FC2") < 0) {
      throw new Error("E_NOT_FOUND: JavCup 详情页缺少影片信息：" + canonical);
    }

    var h1Match = /<h1[^>]*itemProp=["']name["'][^>]*>([\s\S]*?)<\/h1>/i.exec(html) || /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
    var rawTitle = h1Match ? stripTags(h1Match[1]) : item.title;
    if (!rawTitle) {
      rawTitle = item.title;
    }
    var title = cleanTitle(rawTitle, digits);

    var dateMatch =
      /itemProp=["']datePublished["'][^>]*>([^<]+)</i.exec(infoUl) ||
      /itemProp=["']uploadDate["'][^>]*content=["']([^"']+)["']/i.exec(html);
    var releaseDate = dateMatch ? extractDate(stripTags(dateMatch[1])) : null;

    var durationMin = null;
    var durationMatch = /片長:?\s*<\/span>\s*<span[^>]*>([^<]+)</i.exec(infoUl);
    if (durationMatch) {
      durationMin = parseDurationMin(durationMatch[1]);
    }
    if (durationMin === null) {
      var durationMeta = /itemProp=["']duration["'][^>]*content=["']([^"']+)["']/i.exec(html);
      if (durationMeta) {
        durationMin = parseDurationMin(durationMeta[1]);
      }
    }

    var seriesMatch =
      /系列:?\s*<\/span>\s*<span[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/i.exec(infoUl) ||
      /itemProp=["']producer["'][^>]*>[\s\S]{0,160}?<a[^>]*>([\s\S]*?)<\/a>/i.exec(infoUl);
    var series = seriesMatch ? stripTags(seriesMatch[1]) : null;
    if (!series) {
      series = null;
    }

    var actressRaw = collectMatches(infoUl, /<a[^>]*class="[^"]*\bmodel\b[^"]*"[^>]*>([\s\S]*?)<\/a>/gi);
    var actresses = uniqueNames(actressRaw);

    var keywordsBlock = /itemProp=["']keywords["'][^>]*>([\s\S]*?)<\/p>/i.exec(infoUl);
    var genreRaw = [];
    if (keywordsBlock) {
      genreRaw = collectMatches(keywordsBlock[1], /<span[^>]*class="[^"]*\btag-item\b[^"]*"[^>]*>([\s\S]*?)<\/span>/gi);
    }
    if (genreRaw.length === 0) {
      genreRaw = collectMatches(infoBlock, /<span[^>]*class="[^"]*\btag-item\b[^"]*"[^>]*>([\s\S]*?)<\/span>/gi);
    }
    var genres = uniquePlain(genreRaw);

    var cover = "";
    var coverMeta = /itemProp=["']thumbnailUrl["'][^>]*content=["']([^"']+)["']/i.exec(infoBlock);
    if (coverMeta) {
      cover = resolveUrl(decodeEntities(coverMeta[1]));
    }
    if (!cover) {
      var posterMatch = /<video\b[^>]*poster="([^"]+)"/i.exec(infoBlock);
      if (posterMatch) {
        cover = resolveUrl(decodeEntities(posterMatch[1]));
      }
    }
    if (!cover && item.cover) {
      cover = item.cover;
    }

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

    ctx.log.info("FC2 / JavCup 命中", canonical, title, releaseDate, durationMin, "标签=" + genres.length);

    return {
      dvdId: canonical,
      title: title,
      titleZh: title,
      releaseDate: releaseDate,
      durationMin: durationMin,
      studio: null,
      label: null,
      series: series,
      actresses: actresses,
      genres: genres,
      assets: assets
    };
  }

  globalThis.fetchMovie = fetchMovie;
})();