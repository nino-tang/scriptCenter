// ==UserScript==
// @id          paco-javmenu
// @name        PACOPACOMAMA · JavMenu（脚本）
// @version     1.0.0
// @author      media-studio
// @description PACOPACOMAMA 多源刮削：JavMenu 搜索页按 DateCode 精确匹配，取日文标题、发行日期与封面（图片可走代理）
// @sourceType  scraper
// @apiVersion  1
// @supports    date_code
// @domain      javmenu.com
// @permission  http, log
// @priority    40
// @interval    2000
// @mode        fill
// @entry       fetchMovie
// ==/UserScript==
//
// 说明：
//  1. JavMenu 对下划线番号的详情路由会把 052011_373 301 成 052011-373 并落到「猜你喜欢」，
//     因此不请求详情页，改为搜索 /zh/search?wd=052011_373，在结果卡片中按完整番号精确匹配。
//  2. 只取卡片上可靠存在的日文标题、发行日期与封面，作为官方源之外的轻量兜底；
//     标题会去掉番号前缀与站内「シリーズ特設」尾巴。
//  3. 该站封面位于 c0.jdbstatic.com（部分网络直连 403），默认改写为 wsrv.nl 图片代理；
//     可在源配置里设置 {"imageProxy":"off"} 关闭改写，或 {"imageProxy":"https://your-proxy/?url="} 自建。

(function () {
  "use strict";

  var BASE = "https://javmenu.com";
  var IMAGE_PROXY = "https://wsrv.nl/?url=";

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

  function resolveUrl(url) {
    var raw = trim(url);
    if (!raw) {
      return "";
    }
    if (raw.indexOf("//") === 0) {
      raw = "https:" + raw;
    } else if (raw.charAt(0) === "/") {
      raw = BASE + raw;
    }
    return raw;
  }

  function proxied(raw) {
    if (!raw) {
      return "";
    }
    if (raw.indexOf("//") === 0) {
      raw = "https:" + raw;
    }
    var cfg = ctx.config || {};
    var setting = cfg.imageProxy;
    if (setting === false || setting === 0 || setting === "off" || setting === "direct") {
      return raw;
    }
    var prefix = IMAGE_PROXY;
    if (typeof setting === "string" && trim(setting)) {
      prefix = trim(setting);
    }
    var encoded = encodeURIComponent(raw);
    if (prefix.indexOf("%s") >= 0) {
      return prefix.replace("%s", encoded);
    }
    if (prefix.indexOf("{url}") >= 0) {
      return prefix.replace("{url}", encoded);
    }
    return prefix + encoded;
  }

  function extractDate(text) {
    var match = /([0-9]{4}-[0-9]{2}-[0-9]{2})/.exec(String(text || ""));
    return match ? match[1] : null;
  }

  function looksBlocked(body) {
    var text = String(body || "");
    return text.indexOf("Just a moment") >= 0 || text.indexOf("cf-challenge") >= 0;
  }

  function request(url, timeoutMs) {
    var resp = ctx.http.get(url, { timeoutMs: timeoutMs });
    var status = resp && typeof resp.status === "number" ? resp.status : 0;
    if (status === 404 || status === 410) {
      throw new Error("E_NOT_FOUND: JavMenu 页面返回 HTTP " + status);
    }
    if (status === 403 || status === 429) {
      throw new Error("E_BLOCKED: JavMenu 页面返回 HTTP " + status);
    }
    if (status < 200 || status >= 300) {
      throw new Error("E_NETWORK: JavMenu 页面返回 HTTP " + status);
    }
    if (looksBlocked(resp.body)) {
      throw new Error("E_BLOCKED: JavMenu 页面触发人机验证");
    }
    return resp;
  }

  function cleanTitle(rawTitle, code) {
    var text = collapse(rawTitle);
    var prefix = new RegExp(
      "^" + code.ymd + "[-_ ]" + code.seq + "[\\s._-]*",
      "i"
    );
    text = collapse(text.replace(prefix, ""));
    text = collapse(text.replace(/\s*シリーズ特設\s*$/i, ""));
    return text || code.dashed;
  }

  function findSearchItem(html, code) {
    var chunks = String(html || "").split(/<div[^>]*class="[^"]*\bvideo-list-item\b[^"]*"[^>]*>/i);
    for (var i = 1; i < chunks.length; i += 1) {
      var chunk = chunks[i];
      var titleTag = /<h5[^>]*class="[^"]*\bcard-title\b[^"]*"[^>]*>([\s\S]*?)<\/h5>/i.exec(chunk);
      if (!titleTag) {
        continue;
      }
      var codeText = stripTags(titleTag[1]);
      var codeMatch = /(?:^|[^0-9])([0-9]{6})[-_]([0-9]{3})(?:[^0-9]|$)/.exec(codeText);
      if (!codeMatch || codeMatch[1] !== code.ymd || codeMatch[2] !== code.seq) {
        continue;
      }
      var rawTitle = "";
      var attrMatch = /<p[^>]*class="[^"]*\bcard-text\b[^"]*"[^>]*title="([^"]*)"/i.exec(chunk);
      if (attrMatch) {
        rawTitle = collapse(decodeEntities(attrMatch[1]));
      }
      if (!rawTitle) {
        var pMatch = /<p[^>]*class="[^"]*\bcard-text\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(chunk);
        if (pMatch) {
          rawTitle = stripTags(pMatch[1]);
        }
      }
      if (!rawTitle) {
        var altMatch = /<img[^>]*alt="([^"]*)"/i.exec(chunk);
        if (altMatch) {
          rawTitle = collapse(decodeEntities(altMatch[1]).replace(/\s*-\s*JAV目录大全.*$/i, ""));
        }
      }
      if (!rawTitle) {
        continue;
      }
      var timeMatch = /<time[^>]*datetime="([^"]+)"/i.exec(chunk) || /<time[^>]*>([\s\S]*?)<\/time>/i.exec(chunk);
      var dateText = timeMatch ? stripTags(timeMatch[1]) : "";
      if (!dateText) {
        dateText = chunk;
      }
      var coverMatch =
        /<img[^>]*data-src="([^"]+)"/i.exec(chunk) ||
        /<img[^>]*src="([^"]+)"/i.exec(chunk);
      var cover = "";
      if (coverMatch) {
        cover = resolveUrl(decodeEntities(coverMatch[1]));
        if (cover.indexOf("/theme/javmenu/images/") >= 0) {
          cover = "";
        }
      }
      return {
        rawTitle: rawTitle,
        releaseDate: extractDate(dateText),
        cover: cover
      };
    }
    return null;
  }

  function fetchMovie(ctx, input) {
    var code = extractCode(input);
    if (!code) {
      throw new Error("E_INVALID_ARGUMENT: 无法从输入识别 DateCode 番号（应为 YYMMDD_NNN）");
    }
    var searchUrl = BASE + "/zh/search?wd=" + encodeURIComponent(code.underscore);
    ctx.log.info("PACOPACOMAMA / JavMenu 搜索", code.dashed);

    var resp = request(searchUrl, 8500);
    var item = findSearchItem(String(resp.body || ""), code);
    if (!item) {
      throw new Error("E_NOT_FOUND: JavMenu 搜索无精确命中：" + code.dashed);
    }

    var title = cleanTitle(item.rawTitle, code);
    var assets = [];
    if (item.cover) {
      assets.push({
        kind: "poster",
        url: proxied(item.cover),
        referer: searchUrl,
        filename: "poster.jpg",
        order: 0
      });
    }

    ctx.log.info("PACOPACOMAMA / JavMenu 命中", code.dashed, title, item.releaseDate, "封面=" + (assets.length > 0 ? "有" : "无"));

    return {
      dvdId: code.dashed,
      title: title,
      titleZh: null,
      titleJa: title,
      releaseDate: item.releaseDate,
      durationMin: null,
      studio: null,
      label: null,
      series: null,
      actresses: [],
      genres: [],
      assets: assets
    };
  }

  globalThis.fetchMovie = fetchMovie;
})();