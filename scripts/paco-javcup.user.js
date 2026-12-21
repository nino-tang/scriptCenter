// ==UserScript==
// @id          paco-javcup
// @name        PACOPACOMAMA · JavCup（脚本）
// @version     1.0.0
// @author      media-studio
// @description PACOPACOMAMA 多源刮削：JavCup 详情页取中文标题、发行日期、时长、女优、中文标签与高清封面/背景图
// @sourceType  scraper
// @apiVersion  1
// @supports    date_code
// @domain      javcup.com
// @permission  http, log
// @priority    20
// @interval    2000
// @mode        fill
// @entry       fetchMovie
// ==/UserScript==
//
// 说明：
//  1. DateCode（052011_373）可在 JavCup 直接拼详情路径 /movie/052011_373，一次请求完成；
//     不存在时会 302 到 /movies 列表页，脚本按标题/番号精确校验后抛 E_NOT_FOUND。
//  2. 只接受标题以 PACO 开头且番号完全匹配的条目，避免把其它 DateCode 厂商（1Pondo 等）误当成 PACO。
//  3. 该站补全中文标题（titleZh）与中文标签；主源（官方站）已提供日文原题、发行日期与时长，
//     且官方数据更准确（本站把日期记成 2020-09-29、时长记成 120 分钟），合并时官方字段优先。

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

  function extractCode(input) {
    var candidates = [];
    if (input) {
      if (input.cid) {
        candidates.push(String(input.cid));
      }
      if (input.dvdId) {
        candidates.push(String(input.dvdId));
      }
      if (input.dvd_id) {
        candidates.push(String(input.dvd_id));
      }
    }
    for (var i = 0; i < candidates.length; i += 1) {
      var value = trim(candidates[i]);
      var match = /(?:^|[^0-9])([0-9]{6})[-_]([0-9]{3})(?:[^0-9]|$)/.exec(value);
      if (match) {
        return {
          ymd: match[1],
          seq: match[2],
          dashed: match[1] + "-" + match[2],
          underscore: match[1] + "_" + match[2],
          digits: match[1] + match[2]
        };
      }
    }
    return null;
  }

  function uniqueValues(values, skipPlaceholders) {
    var seen = {};
    var out = [];
    for (var i = 0; i < values.length; i += 1) {
      var value = collapse(stripTags(values[i]));
      if (!value) {
        continue;
      }
      var key = value.toLowerCase();
      if (skipPlaceholders && PLACEHOLDER_NAMES[key]) {
        continue;
      }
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
    if (status === 404 || status === 410) {
      throw new Error("E_NOT_FOUND: JavCup 页面返回 HTTP " + status);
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
    return null;
  }

  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function cleanTitle(rawTitle, code, actresses) {
    var text = collapse(rawTitle);
    var prefix = new RegExp(
      "^PACO[\\s._-]*" + escapeRegExp(code.ymd) + "[-_]" + escapeRegExp(code.seq) + "[\\s._-]*",
      "i"
    );
    text = collapse(text.replace(prefix, ""));
    var names = actresses.slice(0).sort(function (a, b) {
      return b.length - a.length;
    });
    var changed = true;
    while (changed) {
      changed = false;
      for (var i = 0; i < names.length; i += 1) {
        var name = names[i];
        if (!name) {
          continue;
        }
        var lead = new RegExp("^" + escapeRegExp(name) + "[\\s._-]*", "i");
        if (lead.test(text)) {
          var next = collapse(text.replace(lead, ""));
          if (next) {
            text = next;
            changed = true;
          }
        }
      }
    }
    return collapse(text) || collapse(rawTitle);
  }

  function fetchMovie(ctx, input) {
    var code = extractCode(input);
    if (!code) {
      throw new Error("E_INVALID_ARGUMENT: 无法从输入识别 DateCode 番号（应为 YYMMDD_NNN）");
    }
    var detailUrl = BASE + "/movie/" + code.underscore;
    ctx.log.info("PACOPACOMAMA / JavCup 查询", code.dashed);

    var detailResp = request(detailUrl, 8500);
    var html = String(detailResp.body || "");

    var titleMatch = /<h1[^>]*itemProp=["']name["'][^>]*>([\s\S]*?)<\/h1>/i.exec(html) ||
      /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
    var rawTitle = titleMatch ? stripTags(titleMatch[1]) : "";
    var codePattern = new RegExp(
      "(?:^|[^0-9])" + escapeRegExp(code.ymd) + "[-_]" + escapeRegExp(code.seq) + "(?:[^0-9]|$)"
    );
    if (!rawTitle || !/^PACO(?:\s|$)/i.test(rawTitle) || !codePattern.test(rawTitle)) {
      throw new Error("E_NOT_FOUND: JavCup 无 PACO 精确命中：" + code.dashed);
    }

    var wrapperIndex = html.indexOf("movie-detail-wrapper");
    var infoBlock = wrapperIndex >= 0 ? html.slice(wrapperIndex, wrapperIndex + 9000) : html;
    var infoUlMatch = /<ul[^>]*class="[^"]*\binformation\b[^"]*"[^>]*>([\s\S]*?)<\/ul>/i.exec(infoBlock);
    if (!infoUlMatch) {
      throw new Error("E_NOT_FOUND: JavCup 详情页缺少影片信息：" + code.dashed);
    }
    var infoUl = infoUlMatch[1];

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

    var actressRaw = collectMatches(infoUl, /<a[^>]*class="[^"]*\bmodel\b[^"]*"[^>]*>([\s\S]*?)<\/a>/gi);
    var actresses = uniqueValues(actressRaw, true);

    var genreRaw = [];
    var keywordsBlock = /itemProp=["']keywords["'][^>]*>([\s\S]*?)<\/p>/i.exec(infoUl);
    if (keywordsBlock) {
      genreRaw = collectMatches(keywordsBlock[1], /<span[^>]*class="[^"]*\btag-item\b[^"]*"[^>]*>([\s\S]*?)<\/span>/gi);
    }
    if (genreRaw.length === 0) {
      genreRaw = collectMatches(infoBlock, /<span[^>]*class="[^"]*\btag-item\b[^"]*"[^>]*>([\s\S]*?)<\/span>/gi);
    }
    var genres = uniqueValues(genreRaw, false);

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

    var title = cleanTitle(rawTitle, code, actresses);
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

    ctx.log.info(
      "PACOPACOMAMA / JavCup 命中",
      code.dashed,
      title,
      releaseDate,
      durationMin,
      "女优=" + actresses.length,
      "标签=" + genres.length
    );

    return {
      dvdId: code.dashed,
      title: title,
      titleZh: title,
      titleJa: null,
      releaseDate: releaseDate,
      durationMin: durationMin,
      studio: null,
      label: null,
      series: null,
      actresses: actresses,
      genres: genres,
      assets: assets
    };
  }

  globalThis.fetchMovie = fetchMovie;
})();