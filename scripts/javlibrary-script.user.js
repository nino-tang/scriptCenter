// ==UserScript==
// @id javlibrary-script
// @name JavLibrary（脚本）
// @version 1.0.0
// @author media-studio
// @description JavLibrary 刮削源脚本：识别码搜索精确匹配番号 → 详情页字段（识别码/发行日期/长度/导演/制作商/发行商/评分/类别/演员）、海报与剧照
// @sourceType scraper
// @apiVersion 1
// @supports standard
// @domain javlibrary.com
// @permission http
// @priority 90
// @interval 3000
// @mode primary
// @entry fetchMovie
// ==/UserScript==
//
// 站点结构分析（2026-12 实测 www.javlibrary.com/cn，桌面 UA）：
//  1. 搜索：GET /{lang}/vl_searchbyid.php?keyword={番号}，返回结果列表
//       <div class="videothumblist"><div class="videos">
//         <div class="video" id="vid_<slug>">
//           <a href="./<slug>.html" title="...">
//             <div class="id">IPX-535</div>
//             <img src="...">
//             <div class="title">影片标题</div>
//           </a>
//           ...
//         </div>
//       </div></div>
//     同一个番号可能同时有普通版与 Blu-ray 版（两条 .video），按文档顺序取首个
//     番号精确匹配项；若搜索请求被重定向/直接落到详情页，则直接解析详情。
//  2. 详情：/{lang}/<slug>.html
//       #video_title a[rel="bookmark"]                       标题（含番号前缀，输出前剥离）
//       #video_jacket_img[src]                                海报（pics.dmm.co.jp，非 DMM 片有 onerror 兜底）
//       #video_id .text                                       识别码
//       #video_date .text                                     发行日期
//       #video_length .text                                   长度（分钟）
//       #video_director .text a / #video_maker .text a / #video_label .text a
//       #video_review .score                                  评分，形如 (8.60)
//       #video_genres .genre a                                类别
//       #video_cast .cast a                                   演员
//       div.previewthumbs a[href]                             剧照原图（锚 href 为大图，img src 为缩略图）
//     站点不提供 plot / fanart / 预览视频，故只输出上述字段与 poster/still 资产。
//  3. Cloudflare：普通 HTTP 客户端（含 reqwest）常被 403「Just a moment...」挑战拦截
//     （内置 javlibrary 源也因此标记 Blocked 403）。脚本显式识别挑战页并抛 E_BLOCKED，
//     不把挑战页当解析失败；需在可直连网络、可用镜像或完成验证的出口上使用。
//  4. 配置：ctx.config.mirrors[0] 作为站点根（默认 https://www.javlibrary.com，自定义域名
//     需自行加入 @domain），ctx.config.lang 选界面语言 cn/tw/ja/en（默认 cn，
//     字段解析依赖元素 id/class，与界面语言无关），ctx.config.referer 作为首选 Referer。
//  5. 番号匹配：大写去分隔符后相等；目标未写前导零时兼容站点补零（SSIS-1 ↔ SSIS-001），
//     目标显式带前导零时零位必须一致（MBD-016 ≠ MBD-16），相似番号一律 E_NOT_FOUND。
//  6. 只使用 ctx（http / html / log），不碰 fetch / XMLHttpRequest / require / process / console。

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

  /// 番号匹配：先比规范形；目标未写前导零时允许站点补零（SSIS1 ↔ SSIS001）；
  /// 目标显式写零（数字段以 0 开头）时只接受完全相等。
  function idMatches(target, candidate) {
    var t = normalizeId(target);
    var c = normalizeId(candidate);
    if (!t || !c) {
      return false;
    }
    if (t === c) {
      return true;
    }
    var tm = /^(.*?)([0-9]+)$/.exec(t);
    var cm = /^(.*?)([0-9]+)$/.exec(c);
    if (!tm || !cm || tm[1] !== cm[1]) {
      return false;
    }
    if (tm[2].charAt(0) === "0") {
      return false;
    }
    var ts = tm[2].replace(/^0+/, "") || "0";
    var cs = cm[2].replace(/^0+/, "") || "0";
    return ts === cs;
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

  function extractFloat(text) {
    var match = /([0-9]+(?:\.[0-9]+)?)/.exec(String(text || ""));
    if (!match) {
      return null;
    }
    var value = parseFloat(match[1]);
    return isNaN(value) ? null : value;
  }

  function attrOf(node, name) {
    if (!node || !node.attrs) {
      return "";
    }
    var value = node.attrs[name];
    return value === null || value === undefined ? "" : trim(value);
  }

  function firstNonEmptyText(nodes) {
    for (var i = 0; i < nodes.length; i += 1) {
      var text = trim(nodes[i].text);
      if (text) {
        return text;
      }
    }
    return "";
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

  function sourceSettings() {
    var cfg = ctx.config || {};
    var base = "https://www.javlibrary.com";
    var mirrors = cfg.mirrors;
    if (mirrors && typeof mirrors.length === "number" && mirrors.length > 0) {
      var first = mirrors[0];
      if (typeof first === "string" && trim(first)) {
        base = trim(first).replace(/\/+$/, "");
      }
    }
    var lang = "cn";
    if (typeof cfg.lang === "string") {
      var wanted = trim(cfg.lang).toLowerCase();
      if (wanted === "cn" || wanted === "tw" || wanted === "ja" || wanted === "en") {
        lang = wanted;
      }
    }
    var referer = "";
    if (typeof cfg.referer === "string" && trim(cfg.referer)) {
      referer = trim(cfg.referer);
    }
    return { base: base, lang: lang, referer: referer };
  }

  function isCloudflareChallenge(status, body) {
    if (status !== 403 && status !== 503) {
      return false;
    }
    return /Just a moment|Performing security verification|challenges\.cloudflare\.com|Enable JavaScript and cookies|cf-chl/i.test(
      String(body || "")
    );
  }

  function fetchPage(url, referer, stage) {
    var headers = {
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8"
    };
    if (referer) {
      headers.Referer = referer;
    }
    var resp = ctx.http.get(url, { headers: headers, timeoutMs: 20000 });
    if (isCloudflareChallenge(resp.status, resp.body)) {
      throw new Error(
        "E_BLOCKED: JavLibrary " + stage + "被 Cloudflare 人机验证拦截（403），需可直连的网络或可用镜像"
      );
    }
    if (resp.status === 404) {
      throw new Error("E_NOT_FOUND: JavLibrary " + stage + "返回 HTTP 404");
    }
    if (resp.status === 403 || resp.status === 429) {
      throw new Error("E_BLOCKED: JavLibrary " + stage + "返回 HTTP " + resp.status);
    }
    if (resp.status < 200 || resp.status >= 300) {
      throw new Error("E_NETWORK: JavLibrary " + stage + "返回 HTTP " + resp.status);
    }
    return resp;
  }

  function resolveUrl(href, origin, currentUrl) {
    var value = trim(href);
    if (!value) {
      return "";
    }
    if (/^https?:\/\//i.test(value)) {
      return value;
    }
    if (value.indexOf("//") === 0) {
      return "https:" + value;
    }
    var originMatch = /^(https?:\/\/[^\/]+)/i.exec(String(currentUrl || origin));
    var host = originMatch ? originMatch[1] : origin;
    if (value.charAt(0) === "/") {
      return host + value;
    }
    var cleanCurrent = String(currentUrl || "").split("#")[0].split("?")[0];
    var dir = cleanCurrent.replace(/[^\/]*$/, "");
    while (value.indexOf("../") === 0) {
      value = value.slice(3);
      dir = dir.replace(/\/[^\/]*\/$/, "/");
    }
    while (value.indexOf("./") === 0) {
      value = value.slice(2);
    }
    return dir + value;
  }

  function parseSearchItems(html) {
    var out = [];
    var links = ctx.html.select(html, "div.videos div.video a[href]");
    var ids = ctx.html.select(html, "div.videos div.video .id");
    var titles = ctx.html.select(html, "div.videos div.video .title");
    if (links.length > 0 && links.length === ids.length) {
      for (var i = 0; i < links.length; i += 1) {
        out.push({
          id: trim(ids[i].text),
          title: titles[i] ? trim(titles[i].text) : "",
          href: attrOf(links[i], "href")
        });
      }
      return out;
    }
    // 兜底：条目数量不齐时按 .video 分块配对，避免数组错位。
    var chunks = html.split(/<div[^>]*class="[^"]*\bvideo\b[^"]*"[^>]*>/i);
    for (var j = 1; j < chunks.length; j += 1) {
      var chunk = chunks[j];
      var idMatch = /<div[^>]*class="[^"]*\bid\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(chunk);
      var hrefMatch = /<a\b[^>]*href="([^"]+)"/i.exec(chunk);
      if (!idMatch || !hrefMatch) {
        continue;
      }
      var titleMatch = /<div[^>]*class="[^"]*\btitle\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(chunk);
      out.push({
        id: stripTags(idMatch[1]),
        title: titleMatch ? stripTags(titleMatch[1]) : "",
        href: decodeEntities(hrefMatch[1])
      });
    }
    return out;
  }

  function parseDetail(html, detailUrl, inputDvdId, origin) {
    var titleNodes = ctx.html.select(html, '#video_title a[rel="bookmark"]');
    if (titleNodes.length === 0) {
      titleNodes = ctx.html.select(html, "#video_title h3 a");
    }
    if (titleNodes.length === 0) {
      titleNodes = ctx.html.select(html, "#video_title a[href]");
    }
    var title = firstNonEmptyText(titleNodes);
    if (!title) {
      throw new Error("E_PARSE: JavLibrary 详情页缺少标题");
    }

    var dvdId = firstNonEmptyText(ctx.html.select(html, "#video_id .text")) || inputDvdId || "";
    if (dvdId && title.toUpperCase().indexOf(dvdId.toUpperCase()) === 0) {
      var rest = title.slice(dvdId.length);
      if (rest === "" || /^[\s\u3000:：]/.test(rest.charAt(0))) {
        var stripped = trim(rest.replace(/^[\s\u3000:：]+/, ""));
        if (stripped) {
          title = stripped;
        }
      }
    }

    var releaseText = firstNonEmptyText(ctx.html.select(html, "#video_date .text"));
    var durationText = firstNonEmptyText(ctx.html.select(html, "#video_length .text"));

    var directors = uniqueTexts(ctx.html.select(html, "#video_director .text a"));
    if (directors.length === 0) {
      var directorText = firstNonEmptyText(ctx.html.select(html, "#video_director .text"));
      if (directorText) {
        directors = [directorText];
      }
    }
    var studios = uniqueTexts(ctx.html.select(html, "#video_maker .text a"));
    if (studios.length === 0) {
      var studioText = firstNonEmptyText(ctx.html.select(html, "#video_maker .text"));
      if (studioText) {
        studios = [studioText];
      }
    }
    var labels = uniqueTexts(ctx.html.select(html, "#video_label .text a"));
    if (labels.length === 0) {
      var labelText = firstNonEmptyText(ctx.html.select(html, "#video_label .text"));
      if (labelText) {
        labels = [labelText];
      }
    }

    var rating = extractFloat(firstNonEmptyText(ctx.html.select(html, "#video_review .score")));
    var genres = uniqueTexts(ctx.html.select(html, "#video_genres .genre a"));
    var actresses = uniqueTexts(ctx.html.select(html, "#video_cast .cast a"));

    var assets = [];
    var posterNodes = ctx.html.select(html, "#video_jacket_img");
    if (posterNodes.length === 0) {
      posterNodes = ctx.html.select(html, "#video_jacket img[src]");
    }
    for (var p = 0; p < posterNodes.length; p += 1) {
      var posterSrc = attrOf(posterNodes[p], "src") || attrOf(posterNodes[p], "data-src");
      if (!posterSrc || /^data:/i.test(posterSrc)) {
        continue;
      }
      var posterUrl = resolveUrl(posterSrc, origin, detailUrl);
      if (posterUrl) {
        assets.push({
          kind: "poster",
          url: posterUrl,
          referer: detailUrl,
          filename: "poster.jpg",
          order: 0
        });
        break;
      }
    }

    var stillLinks = ctx.html.select(html, "div.previewthumbs a[href]");
    var seenStills = {};
    var stillCount = 0;
    for (var s = 0; s < stillLinks.length && stillCount < 20; s += 1) {
      var href = attrOf(stillLinks[s], "href");
      if (!href || href.charAt(0) === "#" || /^javascript:/i.test(href)) {
        continue;
      }
      var stillUrl = resolveUrl(href, origin, detailUrl);
      if (!stillUrl || seenStills["$" + stillUrl]) {
        continue;
      }
      seenStills["$" + stillUrl] = true;
      var order = stillCount;
      var suffix = order + 1 < 10 ? "0" + (order + 1) : String(order + 1);
      assets.push({
        kind: "still",
        url: stillUrl,
        referer: detailUrl,
        filename: "thumb-" + suffix + ".jpg",
        order: order
      });
      stillCount += 1;
    }

    return {
      dvdId: dvdId || null,
      title: title,
      plot: null,
      releaseDate: extractDate(releaseText),
      durationMin: extractLeadingInt(durationText),
      director: directors.length > 0 ? directors.join(" / ") : null,
      studio: studios.length > 0 ? studios.join(" / ") : null,
      label: labels.length > 0 ? labels.join(" / ") : null,
      series: null,
      rating: rating,
      actresses: actresses,
      genres: genres,
      assets: assets
    };
  }

  function fetchMovie(ctx, input) {
    var dvdId = input && input.dvdId ? String(input.dvdId) : "";
    if (!dvdId) {
      throw new Error("E_INVALID_ARGUMENT: 缺少 dvdId");
    }

    var settings = sourceSettings();
    var base = settings.base;
    var lang = settings.lang;
    var referer = settings.referer || base + "/";
    var searchUrl = base + "/" + lang + "/vl_searchbyid.php?keyword=" + encodeURIComponent(dvdId);
    ctx.log.info("JavLibrary 搜索番号", dvdId);
    var search = fetchPage(searchUrl, referer, "搜索页");
    var searchHtml = String(search.body || "");

    // 搜索请求直接落到详情页（重定向/单条直达）时跳过列表匹配。
    if (
      ctx.html.select(searchHtml, "#video_info").length > 0 &&
      ctx.html.select(searchHtml, "#video_title").length > 0
    ) {
      var directUrl = searchUrl;
      var directLink = ctx.html.select(searchHtml, '#video_title a[rel="bookmark"]');
      if (directLink.length > 0 && attrOf(directLink[0], "href")) {
        directUrl = resolveUrl(attrOf(directLink[0], "href"), base, searchUrl);
      }
      return parseDetail(searchHtml, directUrl, dvdId, base);
    }

    var items = parseSearchItems(searchHtml);
    var chosen = null;
    for (var i = 0; i < items.length; i += 1) {
      if (idMatches(dvdId, items[i].id)) {
        chosen = items[i];
        break;
      }
    }
    if (!chosen) {
      throw new Error("E_NOT_FOUND: JavLibrary 搜索无命中：" + dvdId);
    }

    var detailUrl = resolveUrl(chosen.href, base, searchUrl);
    if (!detailUrl) {
      throw new Error("E_PARSE: JavLibrary 搜索结果缺少详情链接");
    }
    var detail = fetchPage(detailUrl, settings.referer || searchUrl, "详情页");
    var detailHtml = String(detail.body || "");
    if (ctx.html.select(detailHtml, "#video_title").length === 0) {
      throw new Error("E_NOT_FOUND: JavLibrary 详情页不存在或已下架");
    }
    return parseDetail(detailHtml, detailUrl, dvdId, base);
  }

  globalThis.fetchMovie = fetchMovie;
})();