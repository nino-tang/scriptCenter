// ==UserScript==
// @id jav321-script
// @name Jav321（脚本）
// @version 1.0.0
// @author media-studio
// @description Jav321 刮削源脚本：由 mediaStudio 内置 Jav321 适配器抽出，POST 搜索直接解析详情面板
// @sourceType scraper
// @apiVersion 1
// @supports standard,amateur,date_code,heyzo,tokyo_hot,kin8
// @domain jav321.com
// @permission http
// @priority 30
// @interval 2000
// @mode primary
// @entry fetchMovie
// ==/UserScript==
//
// 说明：
//  1. 由 crates/scrape/src/sources/jav321.rs（内置 Jav321 适配器）抽出：POST /search（sn=番号）
//     返回详情页，解析标题 / 出演者 / メーカー / ジャンル / 品番 / 配信開始日 / 収録時間 / 平均評価，
//     以及海报、fanart、预览视频。id 使用 jav321-script 以避免与内置源 jav321 冲突。
//  2. 详情面板的字段行是「<b>标签</b>: 值 <br>」的兄弟文本结构，ctx.html.select 只返回元素节点，
//     因此字段行用正则按 <b>…</b> 到下一个 <b>/<br> 解析；标题、图片、视频仍走 ctx.html.select。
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

  function collapseText(text) {
    return trim(String(text).replace(/[\s\u00a0\u3000]+/g, " "));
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

  function uniqueStrings(items) {
    var seen = {};
    var out = [];
    for (var i = 0; i < items.length; i += 1) {
      var text = trim(items[i]);
      if (!text || seen["$" + text]) {
        continue;
      }
      seen["$" + text] = true;
      out.push(text);
    }
    return out;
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
    return "https://www.jav321.com";
  }

  function configuredReferer() {
    var cfg = ctx.config || {};
    if (typeof cfg.referer === "string" && trim(cfg.referer)) {
      return trim(cfg.referer);
    }
    return "";
  }

  function request(url, fields, referer) {
    var headers = {};
    if (referer) {
      headers.Referer = referer;
    }
    var resp = ctx.http.postForm(url, fields, { headers: headers, timeoutMs: 15000 });
    if (resp.status === 404) {
      throw new Error("E_NOT_FOUND: Jav321 未命中（HTTP 404）");
    }
    if (resp.status === 403 || resp.status === 429) {
      throw new Error("E_BLOCKED: Jav321 返回 HTTP " + resp.status);
    }
    if (resp.status < 200 || resp.status >= 300) {
      throw new Error("E_NETWORK: Jav321 返回 HTTP " + resp.status);
    }
    return resp;
  }

  /// 截取第一个 `<div class="panel panel-info">` 到下一个 panel-info 之间的 HTML。
  function firstPanelHtml(html) {
    var re = /<div[^>]*class="[^"]*panel-info[^"]*"[^>]*>/gi;
    var first = re.exec(html);
    if (!first) {
      return "";
    }
    var next = re.exec(html);
    var start = first.index;
    var end = next ? next.index : html.length;
    return html.slice(start, end);
  }

  function extractAttr(attrs, name) {
    var re = new RegExp("\\b" + name + "\\s*=\\s*(\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i");
    var match = re.exec(String(attrs || ""));
    if (!match) {
      return "";
    }
    var value = match[2] !== undefined ? match[2] : match[3] !== undefined ? match[3] : match[4];
    return decodeEntities(value === undefined ? "" : value);
  }

  function parseLinks(valueHtml) {
    var links = [];
    var re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    var match;
    while ((match = re.exec(valueHtml)) !== null) {
      var name = collapseText(stripTags(match[2]));
      if (name) {
        links.push({ name: name, href: trim(extractAttr(match[1], "href")) });
      }
    }
    return links;
  }

  function parseFieldRows(panelHtml) {
    var fields = {
      dvdId: "",
      studio: "",
      releaseText: "",
      durationText: "",
      ratingText: "",
      actresses: [],
      genres: []
    };
    // 字段行位于第一个 div.col-md-9 内（没有嵌套 div），截出来避免误读其它区域。
    var fieldsHtml = panelHtml;
    var colMatch = /<div[^>]*class="[^"]*\bcol-md-9\b[^"]*"[^>]*>/i.exec(panelHtml);
    if (colMatch) {
      var colStart = colMatch.index + colMatch[0].length;
      var colEnd = panelHtml.indexOf("</div>", colStart);
      fieldsHtml = colEnd > colStart ? panelHtml.slice(colStart, colEnd) : panelHtml.slice(colStart);
    }

    var rowRe = /<b[^>]*>([\s\S]*?)<\/b>([\s\S]*?)(?=<b[\s>]|<br[\s\/>]|<\/div)/gi;
    var match;
    while ((match = rowRe.exec(fieldsHtml)) !== null) {
      var label = collapseText(stripTags(match[1]));
      if (!label) {
        continue;
      }
      var valueHtml = match[2];
      var valueText = collapseText(stripTags(valueHtml)).replace(/^[:：\s]+/, "").trim();
      if (label === "出演者") {
        var actressLinks = parseLinks(valueHtml);
        fields.actresses = actressLinks.map(function (item) {
          return item.name;
        });
      } else if (label === "メーカー") {
        if (valueText) {
          fields.studio = valueText;
        }
      } else if (label === "ジャンル") {
        var genreLinks = parseLinks(valueHtml);
        fields.genres = genreLinks.map(function (item) {
          return item.name;
        });
      } else if (label === "品番") {
        if (valueText) {
          fields.dvdId = valueText;
        }
      } else if (label === "配信開始日") {
        fields.releaseText = valueText;
      } else if (label === "収録時間") {
        fields.durationText = valueText;
      } else if (label === "平均評価") {
        fields.ratingText = valueText;
      }
    }
    return fields;
  }

  function findPlot(panelHtml) {
    // 对应内置适配器：第一个 panel-body 内、没有元素子节点且有文本的 div.col-md-12。
    var re = /<div[^>]*class="[^"]*\bcol-md-12\b[^"]*"[^>]*>([^<]+)<\/div>/gi;
    var match;
    while ((match = re.exec(panelHtml)) !== null) {
      var text = trim(decodeEntities(match[1]));
      if (text) {
        return collapseText(text);
      }
    }
    return "";
  }

  function parseDetail(html, base, inputDvdId) {
    var panel = firstPanelHtml(html);
    if (!panel) {
      throw new Error("E_NOT_FOUND: Jav321 未命中（无详情面板）");
    }
    var headingNodes = ctx.html.select(panel, ".panel-heading h3");
    if (headingNodes.length === 0) {
      throw new Error("E_NOT_FOUND: Jav321 未命中（无详情面板）");
    }
    var fullText = trim(headingNodes[0].text);
    var title = fullText;
    var smallNodes = ctx.html.select(panel, ".panel-heading h3 small");
    if (smallNodes.length > 0) {
      var smallText = trim(smallNodes[0].text);
      if (smallText && fullText.length >= smallText.length &&
          fullText.slice(fullText.length - smallText.length) === smallText) {
        title = trim(fullText.slice(0, fullText.length - smallText.length));
      }
    }
    if (!title) {
      throw new Error("E_PARSE: Jav321 详情页缺少标题");
    }

    var fields = parseFieldRows(panel);
    var plot = findPlot(panel);
    var assets = [];
    var referer = base + "/";

    var posterNodes = ctx.html.select(panel, "div.col-md-3 img.img-responsive[src]");
    if (posterNodes.length > 0) {
      var posterUrl = posterNodes[0].attrs && posterNodes[0].attrs.src ? trim(posterNodes[0].attrs.src) : "";
      if (posterUrl) {
        assets.push({
          kind: "poster",
          url: posterUrl,
          referer: referer,
          filename: "poster.jpg",
          order: 0
        });
      }
    }

    var videoNodes = ctx.html.select(panel, "video#vjs_sample_player");
    if (videoNodes.length > 0) {
      var posterAttr =
        videoNodes[0].attrs && videoNodes[0].attrs.poster ? trim(videoNodes[0].attrs.poster) : "";
      if (posterAttr) {
        assets.push({
          kind: "fanart",
          url: posterAttr,
          referer: referer,
          filename: "fanart.jpg",
          order: 0
        });
      }
      var sourceNodes = ctx.html.select(panel, "video#vjs_sample_player source[src]");
      for (var i = 0; i < sourceNodes.length; i += 1) {
        var src = sourceNodes[i].attrs && sourceNodes[i].attrs.src ? trim(sourceNodes[i].attrs.src) : "";
        if (src) {
          assets.push({
            kind: "preview",
            url: src,
            referer: referer,
            filename: "preview.mp4",
            order: i
          });
        }
      }
    }

    return {
      dvdId: trim(fields.dvdId) || inputDvdId,
      title: title,
      plot: plot || null,
      releaseDate: extractDate(fields.releaseText),
      durationMin: extractLeadingInt(fields.durationText),
      studio: trim(fields.studio) || null,
      rating: extractLeadingFloat(fields.ratingText),
      actresses: uniqueStrings(fields.actresses),
      genres: uniqueStrings(fields.genres),
      assets: assets
    };
  }

  function fetchMovie(ctx, input) {
    var dvdId = input && input.dvdId ? String(input.dvdId) : "";
    if (!dvdId) {
      throw new Error("E_INVALID_ARGUMENT: 缺少 dvdId");
    }

    var base = sourceBase();
    var referer = configuredReferer() || base + "/";
    ctx.log.info("Jav321 搜索番号", dvdId);
    var resp = request(base + "/search", { sn: dvdId }, referer);
    return parseDetail(resp.body, base, dvdId);
  }

  globalThis.fetchMovie = fetchMovie;
})();