// ==UserScript==
// @id          paco-ggjav
// @name        PACOPACOMAMA · GGJAV（脚本）
// @version     1.0.0
// @author      media-studio
// @description PACOPACOMAMA 多源刮削：GGJAV 搜索精确匹配 Paco 番号与详情页，取日文标题、女优、类别与高清封面
// @sourceType  scraper
// @apiVersion  1
// @supports    date_code
// @domain      ggjav.com
// @permission  http, log
// @priority    30
// @interval    2000
// @mode        fill
// @entry       fetchMovie
// ==/UserScript==
//
// 说明：
//  1. GGJAV 搜索接口 /main/search?string=052011_373 可直接命中，但结果页同时含广告/其他影片，
//     必须按卡片标题开头的 Paco 品牌 + 完整番号（含前导零）精确匹配，避免误命中其它 DateCode 厂商。
//  2. 详情页偶尔很慢，详情请求只给 3s；超时就退回搜索结果（标题 + 由 video id 构造的
//     large_{id}.jpg 封面），搜索给 6s，保证整个脚本能在 10s 内结束。
//  3. 详情页正常时二次校验 video_number（如 052011_373-PACO），并补全女优与类别（约 18 个）。

(function () {
  "use strict";

  var BASE = "https://ggjav.com";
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

  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
      throw new Error("E_NOT_FOUND: GGJAV 页面返回 HTTP " + status);
    }
    if (status === 403 || status === 429) {
      throw new Error("E_BLOCKED: GGJAV 页面返回 HTTP " + status);
    }
    if (status < 200 || status >= 300) {
      throw new Error("E_NETWORK: GGJAV 页面返回 HTTP " + status);
    }
    if (looksBlocked(resp.body)) {
      throw new Error("E_BLOCKED: GGJAV 页面触发人机验证");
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

  function codePattern(code) {
    return new RegExp(
      "(?:^|[^0-9])" + escapeRegExp(code.ymd) + "[-_]" + escapeRegExp(code.seq) + "(?:[^0-9]|$)"
    );
  }

  function findSearchItem(html, code) {
    var chunks = String(html || "").split(/<div[^>]*class="columns[^"]*\bitem\b[^"]*"[^>]*>/i);
    var pattern = codePattern(code);
    for (var i = 1; i < chunks.length; i += 1) {
      var chunk = chunks[i];
      var hrefMatch = /href="(\/main\/video\?id=([0-9]+))"/i.exec(chunk);
      if (!hrefMatch) {
        continue;
      }
      var titleMatch =
        /<div[^>]*class="[^"]*item_title[^"]*"[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i.exec(chunk) ||
        /<a[^>]*class="[^"]*gray_a[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(chunk);
      var title = titleMatch ? stripTags(titleMatch[1]) : "";
      if (!title) {
        var alt = /<img[^>]*alt="([^"]+)"/i.exec(chunk);
        if (alt) {
          title = stripTags(alt[1]);
        }
      }
      if (!/^PACO(?:\s|$)/i.test(title) || !pattern.test(title)) {
        continue;
      }
      var coverMatch = /<img[^>]*src="(https?:\/\/cdn-[^"]+)"/i.exec(chunk);
      return {
        path: hrefMatch[1],
        id: hrefMatch[2],
        title: title,
        cover: coverMatch ? resolveUrl(decodeEntities(coverMatch[1])) : ""
      };
    }
    return null;
  }

  function largeCoverFromItem(item) {
    if (item.cover) {
      if (item.cover.indexOf("/small_") >= 0) {
        return item.cover.replace("/small_", "/large_");
      }
      if (/\/large_[0-9]+\.jpg/i.test(item.cover)) {
        return item.cover;
      }
    }
    return "https://cdn-1.ggjav.com/media/video/large_" + item.id + ".jpg";
  }

  function extractCover(html) {
    var og =
      /<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i.exec(html) ||
      /<meta[^>]*content=["']([^"']+)["'][^>]*property=["']og:image["']/i.exec(html);
    if (og && trim(og[1])) {
      return resolveUrl(decodeEntities(og[1]));
    }
    var large = /https?:\/\/cdn-1\.ggjav\.com\/media\/video\/large_[0-9]+\.jpg/i.exec(html);
    return large ? large[0] : "";
  }

  function cleanTitle(rawTitle, code, actresses) {
    var text = collapse(rawTitle);
    var prefix = new RegExp(
      "^Paco[\\s._-]*" + escapeRegExp(code.ymd) + "[-_]" + escapeRegExp(code.seq) + "[\\s._-]*",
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
          var afterLead = collapse(text.replace(lead, ""));
          if (afterLead) {
            text = afterLead;
            changed = true;
          }
        }
        var tail = new RegExp("[\\s._-]*" + escapeRegExp(name) + "$", "i");
        if (tail.test(text)) {
          var afterTail = collapse(text.replace(tail, ""));
          if (afterTail) {
            text = afterTail;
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
    var searchUrl = BASE + "/main/search?string=" + encodeURIComponent(code.underscore);
    ctx.log.info("PACOPACOMAMA / GGJAV 搜索", code.dashed);

    var searchResp = request(searchUrl, 6000);
    var item = findSearchItem(String(searchResp.body || ""), code);
    if (!item) {
      throw new Error("E_NOT_FOUND: GGJAV 搜索无 PACO 精确命中：" + code.dashed);
    }

    var detailUrl = BASE + item.path;
    var detailHtml = "";
    var detailOk = false;
    try {
      var detailResp = request(detailUrl, 3000);
      detailHtml = String(detailResp.body || "");
      var numberBlock = /<div[^>]*class="[^"]*\bvideo_number\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(detailHtml);
      if (numberBlock) {
        var numberText = stripTags(numberBlock[1]);
        if (/PACO/i.test(numberText) && codePattern(code).test(numberText)) {
          detailOk = true;
        } else {
          ctx.log.warn("PACOPACOMAMA / GGJAV 详情页番号不匹配，使用搜索结果兜底", numberText);
        }
      } else {
        ctx.log.warn("PACOPACOMAMA / GGJAV 详情页缺少番号字段，使用搜索结果兜底");
      }
    } catch (err) {
      ctx.log.warn(
        "PACOPACOMAMA / GGJAV 详情页抓取失败，使用搜索结果兜底",
        String(err && err.message ? err.message : err)
      );
    }

    var actresses = [];
    var genres = [];
    var title = cleanTitle(item.title, code, actresses);
    var cover = largeCoverFromItem(item);

    if (detailOk) {
      genres = uniqueValues(
        collectMatches(detailHtml, /<a[^>]*class="[^"]*ctg_tag[^"]*"[^>]*>([\s\S]*?)<\/a>/gi),
        false
      );
      actresses = uniqueValues(
        collectMatches(detailHtml, /<div[^>]*class="[^"]*model_name[^"]*"[^>]*>([\s\S]*?)<\/div>/gi),
        true
      );
      var titleMatch =
        /<h2[^>]*class="[^"]*title_text[^"]*"[^>]*>([\s\S]*?)<\/h2>/i.exec(detailHtml) ||
        /<h2[^>]*>([\s\S]*?)<\/h2>/i.exec(detailHtml);
      if (titleMatch) {
        var detailTitle = cleanTitle(stripTags(titleMatch[1]), code, actresses);
        if (detailTitle) {
          title = detailTitle;
        }
      }
      var detailCover = extractCover(detailHtml);
      if (detailCover) {
        cover = detailCover;
      }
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

    ctx.log.info(
      "PACOPACOMAMA / GGJAV 命中",
      code.dashed,
      title,
      detailOk ? "详情页已校验" : "搜索结果兜底",
      "女优=" + actresses.length,
      "类别=" + genres.length
    );

    return {
      dvdId: code.dashed,
      title: title,
      titleZh: null,
      titleJa: null,
      releaseDate: null,
      durationMin: null,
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