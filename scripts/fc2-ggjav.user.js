// ==UserScript==
// @id          fc2-ggjav
// @name        FC2 · GGJAV（脚本）
// @version     1.0.0
// @author      media-studio
// @description FC2 多资源刮削：GGJAV 搜索（按数字）与详情页，取日文标题、类别与高清封面
// @sourceType  scraper
// @apiVersion  1
// @supports    fc2
// @domain      ggjav.com
// @permission  http, log
// @priority    30
// @interval    2000
// @mode        fill
// @entry       fetchMovie
// ==/UserScript==
//
// 说明：
//  1. GGJAV 搜索框对 FC2-PPV-1568660 这种带横线写法没有结果，必须只搜数字（1568660），
//     再在结果卡片里匹配 FC2PPV-{数字}。
//  2. 该站 FC2 条目不提供日期/时长/女优，只提供日文标题、無碼类别与 960x600 封面。
//     详情页偶尔很慢，因此详情请求只给 2.5s；超时就退回搜索结果（标题 + 由 video id
//     推导的 large_{id}.jpg 封面），保证整个脚本能在 10s 内结束、作为兜底源始终可用。
//  3. 详情页若正常返回，会二次校验 video_number（FC2PPV_1568660）并补充类别/女优。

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

  function extractDigits(dvdId) {
    var raw = trim(dvdId).toUpperCase();
    var match = /FC2[^0-9]*?(?:PPV)?[^0-9]*([0-9]{4,10})/.exec(raw);
    if (match) {
      return match[1];
    }
    var plain = /^([0-9]{4,10})$/.exec(raw);
    return plain ? plain[1] : "";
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
    if (status === 404) {
      throw new Error("E_NOT_FOUND: GGJAV 页面返回 HTTP 404");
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

  function cleanTitle(rawTitle, digits) {
    var text = collapse(rawTitle);
    text = text.replace(/^FC2[-_\s]*(?:PPV)?[-_\s]*[0-9]+[\s._-]*/i, "");
    text = collapse(text);
    return text || "FC2-PPV-" + digits;
  }

  function findSearchItem(html, digits) {
    var chunks = String(html || "").split(/<div[^>]*class="columns[^"]*\bitem\b[^"]*"[^>]*>/i);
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
      var codeMatch = /FC2[-_\s]*(?:PPV)?[-_\s]*([0-9]{4,10})/i.exec(title);
      if (!codeMatch || codeMatch[1] !== digits) {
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

  function fetchMovie(ctx, input) {
    var dvdId = input && input.dvdId ? String(input.dvdId) : "";
    var digits = extractDigits(dvdId);
    if (!digits) {
      throw new Error("E_INVALID_ARGUMENT: 无法从 dvdId 提取 FC2 番号：" + dvdId);
    }
    var canonical = "FC2-PPV-" + digits;
    var searchUrl = BASE + "/main/search?string=" + encodeURIComponent(digits);
    ctx.log.info("FC2 / GGJAV 搜索", canonical);
    var searchResp = request(searchUrl, 5000);
    var item = findSearchItem(String(searchResp.body || ""), digits);
    if (!item) {
      throw new Error("E_NOT_FOUND: GGJAV 搜索无精确命中：" + canonical);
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
        var numberDigits = /FC2[-_\s]*(?:PPV)?[-_\s]*([0-9]{4,10})/i.exec(numberText);
        if (numberDigits && numberDigits[1] === digits) {
          detailOk = true;
        } else {
          ctx.log.warn("FC2 / GGJAV 详情页番号不匹配，使用搜索结果兜底", numberText);
        }
      } else {
        ctx.log.warn("FC2 / GGJAV 详情页缺少番号字段，使用搜索结果兜底");
      }
    } catch (err) {
      ctx.log.warn("FC2 / GGJAV 详情页抓取失败，使用搜索结果兜底", String(err && err.message ? err.message : err));
    }

    var title = cleanTitle(item.title, digits);
    var genres = [];
    var actresses = [];
    var cover = largeCoverFromItem(item);

    if (detailOk) {
      var titleMatch =
        /<h2[^>]*class="[^"]*title_text[^"]*"[^>]*>([\s\S]*?)<\/h2>/i.exec(detailHtml) ||
        /<h2[^>]*>([\s\S]*?)<\/h2>/i.exec(detailHtml);
      if (titleMatch) {
        var detailTitle = cleanTitle(stripTags(titleMatch[1]), digits);
        if (detailTitle) {
          title = detailTitle;
        }
      }
      genres = uniqueValues(collectMatches(detailHtml, /<a[^>]*class="[^"]*ctg_tag[^"]*"[^>]*>([\s\S]*?)<\/a>/gi), false);
      actresses = uniqueValues(collectMatches(detailHtml, /<div[^>]*class="[^"]*model_name[^"]*"[^>]*>([\s\S]*?)<\/div>/gi), true);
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
      "FC2 / GGJAV 命中",
      canonical,
      title,
      detailOk ? "详情页已校验" : "搜索结果兜底",
      "类别=" + genres.length
    );

    return {
      dvdId: canonical,
      title: title,
      titleZh: null,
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