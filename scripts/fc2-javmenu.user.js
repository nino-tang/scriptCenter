// ==UserScript==
// @id          fc2-javmenu
// @name        FC2 · JavMenu（脚本）
// @version     1.0.0
// @author      media-studio
// @description FC2 多资源刮削：JavMenu 详情页取日文原题、发行日期、时长、女优、类别与官方剧照
// @sourceType  scraper
// @apiVersion  1
// @supports    fc2
// @domain      javmenu.com
// @permission  http, log
// @priority    5
// @interval    2000
// @mode        primary
// @entry       fetchMovie
// ==/UserScript==
//
// 说明：
//  1. FC2 番号在 JavMenu 的详情地址是固定规则：https://javmenu.com/zh/FC2-{数字}，
//     无需搜索，一次请求即可判断是否存在（不存在的番号会落到「猜你喜欢」页，没有影片资料块）。
//  2. JavMenu 聚合了 JavDB 资料：日文原标题、发行日期、时长、女优、中文类别与 10 张剧照。
//     剧照/封面源站 c0.jdbstatic.com 对部分代理出口会返回 Cloudflare 403，
//     因此默认把图片改写为 wsrv.nl 图片代理；如你的网络可直连源站，可在源配置里设置
//     {"imageProxy":"off"} 关闭改写，或 {"imageProxy":"https://your-proxy/?url="} 自建。
//  3. 中文标题、系列与标签由 fc2-javcup 补全源并行合并，GGJAV 作为备用兜底源。

(function () {
  "use strict";

  var BASE = "https://javmenu.com";
  var IMAGE_PROXY = "https://wsrv.nl/?url=";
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

  function uniqueStrings(items) {
    var seen = {};
    var out = [];
    for (var i = 0; i < items.length; i += 1) {
      var value = collapse(stripTags(items[i]));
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

  function collectMatches(html, regex) {
    var out = [];
    var match;
    regex.lastIndex = 0;
    while ((match = regex.exec(html)) !== null) {
      out.push(match[1]);
    }
    return out;
  }

  function proxied(url) {
    var raw = trim(url);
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

  function looksBlocked(body) {
    var text = String(body || "");
    return text.indexOf("Just a moment") >= 0 || text.indexOf("cf-challenge") >= 0;
  }

  function request(url) {
    var resp = ctx.http.get(url, { timeoutMs: 8500 });
    var status = resp && typeof resp.status === "number" ? resp.status : 0;
    if (status === 404) {
      throw new Error("E_NOT_FOUND: JavMenu 页面返回 HTTP 404");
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

  function extractTitle(html, infoBlock, digits) {
    var h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(infoBlock) || /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
    var raw = h1 ? stripTags(h1[1]) : "";
    if (!raw) {
      var desc = /<meta[^>]*name="description"[^>]*content="([^"]*)"/i.exec(html);
      if (desc) {
        var titleMatch = /影片名是([\s\S]*?)，\s*发佈日期/.exec(stripTags(desc[1]));
        if (titleMatch) {
          raw = titleMatch[1];
        }
      }
    }
    var text = collapse(raw);
    text = text.replace(/^FC2[-_\s]*[0-9]+[\s._-]*/i, "");
    text = text.replace(/\s*免费AV在线看\s*$/i, "");
    text = collapse(text);
    return text || "FC2-PPV-" + digits;
  }

  function extractDate(infoBlock) {
    var patterns = [
      /<span[^>]*>\s*发佈于:?\s*(?:&nbsp;)?\s*<\/span>\s*<span[^>]*>\s*([0-9]{4}-[0-9]{2}-[0-9]{2})\s*<\/span>/i,
      /发佈于[^0-9]{0,120}([0-9]{4}-[0-9]{2}-[0-9]{2})/i
    ];
    for (var i = 0; i < patterns.length; i += 1) {
      var match = patterns[i].exec(infoBlock);
      if (match) {
        return match[1];
      }
    }
    return null;
  }

  function extractDuration(infoBlock) {
    var patterns = [
      /时长:?\s*(?:&nbsp;)?\s*<\/span>\s*<span[^>]*>\s*([0-9]+)\s*分钟\s*<\/span>/i,
      /时长[^0-9]{0,80}([0-9]+)\s*分钟/i,
      /时长[^0-9]{0,80}([0-9]+)\s*分/i
    ];
    for (var i = 0; i < patterns.length; i += 1) {
      var match = patterns[i].exec(infoBlock);
      if (match) {
        var minutes = parseInt(match[1], 10);
        if (!isNaN(minutes) && minutes > 0) {
          return minutes;
        }
      }
    }
    return null;
  }

  function extractCover(html) {
    var og =
      /<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i.exec(html) ||
      /<meta[^>]*content=["']([^"']+)["'][^>]*property=["']og:image["']/i.exec(html);
    if (og && trim(og[1])) {
      return trim(og[1]);
    }
    var img = /<div[^>]*class="[^"]*single-video[^"]*"[^>]*>[\s\S]{0,600}?<img[^>]*src="([^"]+)"/i.exec(html);
    return img ? trim(img[1]) : "";
  }

  function extractSamples(html) {
    var regex = /https?:\/\/c0\.jdbstatic\.com\/samples\/[^"'\s<>()]+_l_([0-9]+)\.jpg/gi;
    var seen = {};
    var items = [];
    var match;
    while ((match = regex.exec(html)) !== null) {
      var url = match[0].replace(/&amp;/g, "&");
      if (seen[url]) {
        continue;
      }
      seen[url] = true;
      items.push({ url: url, index: parseInt(match[1], 10) });
    }
    items.sort(function (a, b) {
      if (a.index !== b.index) {
        return a.index - b.index;
      }
      return a.url < b.url ? -1 : a.url > b.url ? 1 : 0;
    });
    var out = [];
    for (var i = 0; i < items.length; i += 1) {
      out.push(items[i].url);
    }
    return out;
  }

  function fetchMovie(ctx, input) {
    var dvdId = input && input.dvdId ? String(input.dvdId) : "";
    var digits = extractDigits(dvdId);
    if (!digits) {
      throw new Error("E_INVALID_ARGUMENT: 无法从 dvdId 提取 FC2 番号：" + dvdId);
    }
    var canonical = "FC2-PPV-" + digits;
    var pageUrl = BASE + "/zh/FC2-" + digits;
    ctx.log.info("FC2 / JavMenu 请求", canonical, pageUrl);
    var resp = request(pageUrl);
    var html = String(resp.body || "");

    var infoIndex = html.indexOf("影片资料");
    if (infoIndex < 0) {
      throw new Error("E_NOT_FOUND: JavMenu 未收录 " + canonical);
    }
    var infoBlock = html.slice(infoIndex, infoIndex + 8000);

    var codeBlock = /<div[^>]*class="[^"]*\bcode\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(infoBlock);
    if (!codeBlock) {
      throw new Error("E_NOT_FOUND: JavMenu 页面缺少番号信息：" + canonical);
    }
    var codeText = stripTags(codeBlock[1]);
    var codeMatch = /FC2\s*[-–—]?\s*([0-9]+)/i.exec(codeText);
    if (!codeMatch || codeMatch[1] !== digits) {
      throw new Error("E_NOT_FOUND: JavMenu 页面番号不匹配：" + codeText);
    }

    var title = extractTitle(html, infoBlock, digits);
    var releaseDate = extractDate(infoBlock);
    var durationMin = extractDuration(infoBlock);
    var actresses = uniqueStrings(collectMatches(infoBlock, /<a[^>]*class="[^"]*\bactress\b[^"]*"[^>]*>([\s\S]*?)<\/a>/gi));
    var genres = uniqueStrings(collectMatches(infoBlock, /<a[^>]*class="[^"]*\bgenre\b[^"]*"[^>]*>([\s\S]*?)<\/a>/gi));

    var assets = [];
    var cover = extractCover(html);
    if (cover) {
      assets.push({
        kind: "poster",
        url: proxied(cover),
        referer: pageUrl,
        filename: "poster.jpg",
        order: 0
      });
    }
    var samples = extractSamples(html);
    var limit = samples.length > 20 ? 20 : samples.length;
    for (var i = 0; i < limit; i += 1) {
      var no = i + 1;
      var suffix = no < 10 ? "0" + no : String(no);
      assets.push({
        kind: "still",
        url: proxied(samples[i]),
        referer: pageUrl,
        filename: "thumb-" + suffix + ".jpg",
        order: i
      });
    }

    ctx.log.info("FC2 / JavMenu 命中", canonical, title, releaseDate, durationMin, "剧照=" + samples.length);

    return {
      dvdId: canonical,
      title: title,
      titleZh: null,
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