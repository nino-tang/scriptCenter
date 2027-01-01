// ==UserScript==
// @id          fc2-iqqtv
// @name        FC2 · iQQTV + JAVBIT（免登录高清封面）
// @version     1.1.0
// @description 针对 JavDB 需登录、GGJAV/JavCup 漏收的 FC2 番号：iQQTV 优先精确匹配取官方 DVD 封面、日文标题、販売日、时长、标签与剧照，JAVBIT 补全卖家原标题与评分（含墙钟预算守卫，严格区分网络超时与未收录）。
// @author      mediaStudio
// @domain      iqqtv.net
// @domain      javbit.net
// @domain      javjavhd.com
// @sourceType  scraper
// @apiVersion  1
// @entry       fetchMovie
// @permission  http, log
// @supports    fc2
// @priority    4
// @interval    300
// @mode        primary
// ==/UserScript==

(function () {
  "use strict";

  var IQQTV_BASE = "https://iqqtv.net";
  var JAVBIT_BASE = "https://javbit.net";
  var JAVJAVHD_BASE = "https://javjavhd.com";
  var UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

  // 宿主沙箱默认 10s 硬超时；预留 1s 给 JSON 序列化与收尾，任何请求都不许把预算拖爆。
  var BUDGET_MS = 9000;

  // 非内容标签（分辨率、平台营销词等），不写入 genres。
  var GENRE_BLOCKLIST = {
    "1080p": true,
    "720p": true,
    "4k": true,
    "hd": true,
    "hd高畫質": true,
    "hd高画質": true,
    "高清": true,
    "无码": true,
    "無碼": true,
    "中文字幕": true,
    "字幕": true,
    "fc2": true,
    "fc2ppv": true,
    "ppv": true,
    "中文": true,
    "网黄": true,
    "网红": true,
    "a片": true,
    "プレミアムvr": true,
    "fc2高清版": true
  };

  function trim(s) {
    return String(s == null ? "" : s)
      .replace(/^[ \t\r\n\u00a0\u3000]+/, "")
      .replace(/[ \t\r\n\u00a0\u3000]+$/, "");
  }

  // 折叠连续空白为一处半角空格（用于简介、卖家名、标签等单行文本）。
  function cleanOneLine(s) {
    return trim(String(s == null ? "" : s).replace(/[\s\u00a0\u3000]+/g, " "));
  }

  function orNull(s) {
    var t = trim(s);
    return t === "" ? null : t;
  }

  function errMsg(e) {
    return String(e && e.message ? e.message : e);
  }

  // 宿主的 404（NotFound → E_BLOCKED "源站无此资源：HTTP 404"）代表目标确实不存在，
  // 与网络超时 / 连接失败（E_NETWORK）严格分开，不能把断网当成“未收录”。
  function isHttp404(e) {
    var m = errMsg(e);
    return m.indexOf("HTTP 404") >= 0 || m.indexOf("源站无此资源") >= 0;
  }

  function extractDigits(raw) {
    var s = String(raw == null ? "" : raw).trim();
    var m = /(?:fc2[\s_-]*(?:ppv[\s_-]*)?)?(\d{5,8})/i.exec(s);
    return m ? m[1] : null;
  }

  function httpGet(ctx, url, timeoutMs, referer) {
    var headers = {
      "User-Agent": UA,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "ja,zh-CN;q=0.9,en;q=0.8"
    };
    if (referer) headers.Referer = referer;
    return ctx.http.get(url, {
      headers: headers,
      timeoutMs: Math.max(300, Math.floor(timeoutMs || 4000))
    });
  }

  // 从标题文本里提取片尾 FC2 番号数字（兼容 `FC2-PPV  470194`、`FC2-PPV-4413648`、`[FC2-PPV-123]`）。
  function splitFc2Title(rawText) {
    var s = cleanOneLine(rawText);
    s = s.replace(/^獨家\s*/, "").replace(/^独家\s*/, "");
    var m = /FC2[\s\u00a0_-]*PPV[\s\u00a0_-]*(\d{5,8})\s*$/i.exec(s);
    if (!m) {
      m = /[\[(（]\s*FC2[\s\u00a0_-]*(?:PPV[\s\u00a0_-]*)?(\d{5,8})\s*[\])）]\s*$/i.exec(s);
    }
    if (m) {
      return { digits: m[1], title: trim(s.slice(0, m.index)) };
    }
    return { digits: null, title: s };
  }

  function parseDurationMin(text) {
    var t = cleanOneLine(text);
    if (!t) return null;
    var hms = /(\d{1,2}):(\d{2}):(\d{2})/.exec(t);
    if (hms) {
      return Math.round(Number(hms[1]) * 60 + Number(hms[2]) + Number(hms[3]) / 60);
    }
    var ms = /(?:^|\s)(\d{1,3}):(\d{2})(?:\s|$)/.exec(t);
    if (ms) {
      return Math.round(Number(ms[1]) + Number(ms[2]) / 60);
    }
    return null;
  }

  function parseReleaseDate(text) {
    var m = /(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})/.exec(String(text || ""));
    if (!m) return null;
    var mm = Number(m[2]);
    var dd = Number(m[3]);
    if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
    return (
      m[1] +
      "-" +
      ("0" + mm).slice(-2) +
      "-" +
      ("0" + dd).slice(-2)
    );
  }

  // ---------------- iQQTV ----------------

  function findIqqtvMatches(ctx, html, digits) {
    var names = ctx.html.select(html, 'a.ga_name[href*="player.php"]');
    var descs = ctx.html.select(html, "div[data-description]");
    var blocks = ctx.html.select(html, "[data-uuid]");
    var results = [];
    var seenUuid = {};

    for (var i = 0; i < names.length; i++) {
      var node = names[i];
      var attrs = node.attrs || {};
      var titleAttr = attrs.title || node.text || "";
      var split = splitFc2Title(titleAttr);
      if (split.digits !== digits) {
        continue;
      }
      var href = attrs.href || "";
      var um = /[?&]uuid=([A-Za-z0-9_]+)/.exec(href);
      if (!um) continue;
      var uuid = um[1];
      if (seenUuid[uuid]) continue;
      seenUuid[uuid] = true;

      var durationSec = null;
      for (var j = 0; j < blocks.length; j++) {
        var bAttrs = blocks[j].attrs || {};
        if (bAttrs["data-uuid"] === uuid) {
          if (bAttrs["data-time"] && /^\d+$/.test(bAttrs["data-time"])) {
            durationSec = Number(bAttrs["data-time"]);
            break;
          }
        }
      }
      if (durationSec === null) {
        var tm = /(\d{1,2}:\d{2}:\d{2})/.exec(node.text || "");
        var dmin = tm ? parseDurationMin(tm[1]) : null;
        if (dmin !== null) durationSec = Math.round(dmin * 60);
      }

      var desc = "";
      if (i < descs.length && descs[i].attrs && descs[i].attrs["data-description"]) {
        desc = cleanOneLine(descs[i].attrs["data-description"]);
      }

      results.push({
        uuid: uuid,
        detailUrl: IQQTV_BASE + "/jp/player.php?uuid=" + encodeURIComponent(uuid) + "&cat=19",
        searchTitle: split.title,
        desc: desc,
        durationSec: durationSec
      });
    }
    return results;
  }

  function parseIqqtvDetail(ctx, html, digits, candidate) {
    var ogTitles = ctx.html.select(html, 'meta[property="og:title"]');
    var ogTitle = ogTitles.length && ogTitles[0].attrs ? ogTitles[0].attrs.content || "" : "";
    var h1s = ctx.html.select(html, "h1[itemprop='name']");
    if (!h1s.length) h1s = ctx.html.select(html, "h1");
    var h1Text = h1s.length ? h1s[0].text || "" : "";

    var dTitle = splitFc2Title(ogTitle.split("|")[0] || h1Text);
    var hTitle = splitFc2Title(h1Text);
    var verified =
      dTitle.digits === digits ||
      hTitle.digits === digits ||
      (candidate && splitFc2Title(candidate.searchTitle + " FC2-PPV " + digits).digits === digits && new RegExp("(^|\\D)" + digits + "(\\D|$)").test(h1Text + " " + ogTitle));
    if (!verified) {
      return null;
    }

    var title =
      (hTitle.digits === digits && hTitle.title) ||
      (dTitle.digits === digits && dTitle.title) ||
      (candidate && candidate.searchTitle) ||
      "";

    var posters = ctx.html.select(html, 'meta[property="og:image"]');
    var poster = posters.length && posters[0].attrs ? trim(posters[0].attrs.content || "") : "";
    if (poster && poster.indexOf("http") !== 0) poster = "";

    var dateStr = null;
    var company = null;
    var noteDates = ctx.html.select(html, "div.note div.date");
    if (noteDates.length) dateStr = parseReleaseDate(noteDates[0].text);
    var noteCompanies = ctx.html.select(html, "div.note div.company");
    if (noteCompanies.length) company = orNull(cleanOneLine(noteCompanies[0].text));

    var plot = null;
    var introPs = ctx.html.select(html, "div.intro p");
    if (introPs.length) {
      var rawPlot = String(introPs[0].text || "").replace(/^\s*紹介[:：]\s*/, "");
      plot = orNull(cleanOneLine(rawPlot));
    }
    if (!plot && candidate && candidate.desc) plot = orNull(candidate.desc);

    var genres = [];
    var tagLinks = ctx.html.select(html, 'div.tag-info a[href*="s_type=tag"]');
    for (var i = 0; i < tagLinks.length; i++) {
      var t = cleanOneLine(tagLinks[i].text);
      if (!t) continue;
      if (GENRE_BLOCKLIST[t.toLowerCase()]) continue;
      if (genres.indexOf(t) < 0) genres.push(t);
    }

    var stills = [];
    var stillNodes = ctx.html.select(html, "li.vdplay01 img[data-src]");
    for (var k = 0; k < stillNodes.length; k++) {
      var src = trim((stillNodes[k].attrs || {})["data-src"] || "");
      if (!src || src.indexOf("https://") !== 0 || src.indexOf("/images/") < 0) continue;
      if (stills.indexOf(src) < 0) stills.push(src);
      if (stills.length >= 6) break;
    }

    return {
      title: orNull(title),
      poster: orNull(poster),
      releaseDate: dateStr,
      company: company && company !== "FC2高清版" ? company : null,
      plot: plot,
      genres: genres,
      stills: stills,
      durationMin: candidate && candidate.durationSec ? Math.round(candidate.durationSec / 60) : null
    };
  }

  // ---------------- JAVBIT ----------------

  function fetchJavbit(ctx, digits, timeoutMs) {
    var url = JAVBIT_BASE + "/fc2-ppv-" + digits + "/";
    var resp = httpGet(ctx, url, timeoutMs, JAVBIT_BASE + "/");
    if (resp && resp.status === 404) return { confirmedMiss: true };
    var html = String(resp.body || "");

    var titles = ctx.html.select(html, "h1.postTitle");
    if (!titles.length) titles = ctx.html.select(html, ".postContent p");
    var foundTitle = null;
    for (var i = 0; i < titles.length; i++) {
      var t = trim(titles[i].text);
      var m = /^FC2[\s\u00a0]*PPV[\s\u00a0]+(\d{5,8})[\s\u00a0]+([\s\S]+)$/i.exec(t);
      if (m && m[1] === digits) {
        foundTitle = trim(m[2]);
        break;
      }
    }
    if (!foundTitle) {
      // 200 但页面没有匹配的番号标题（如少位番号被重定向到长番号），视为确认未收录。
      return { confirmedMiss: true };
    }

    var paragraphs = ctx.html.select(html, ".postContent p");
    var seller = null;
    var date = null;
    var durationMin = null;
    var rating = null;
    for (var j = 0; j < paragraphs.length; j++) {
      var txt = paragraphs[j].text || "";
      if (txt.indexOf("販売者") < 0 && txt.indexOf("販売日") < 0) continue;
      var lines = txt.split(/\r?\n/);
      for (var k = 0; k < lines.length; k++) {
        var line = cleanOneLine(lines[k]);
        if (line.indexOf("販売者") === 0) seller = orNull(cleanOneLine(line.slice(3)));
        else if (line.indexOf("販売日") === 0) date = parseReleaseDate(line.slice(3));
        else if (line.indexOf("再生時間") === 0) durationMin = parseDurationMin(line.slice(4));
        else if (line.indexOf("評価") === 0) {
          var rm = /評価[\s\u00a0]+([0-9.]+)/.exec(line);
          if (rm) {
            var rv = Number(rm[1]);
            if (isFinite(rv) && rv >= 0 && rv <= 5) rating = Math.round(rv * 20) / 10;
          }
        }
      }
    }

    return {
      title: foundTitle,
      studio: seller,
      releaseDate: date,
      durationMin: durationMin,
      rating: rating
    };
  }

  function fetchJavjavhdPoster(ctx, digits, timeoutMs) {
    var resp = httpGet(ctx, JAVJAVHD_BASE + "/porn/fc2-ppv-" + digits + "/", timeoutMs, JAVJAVHD_BASE + "/");
    var html = String(resp.body || "");
    // 未收录会 302 回首页，首页可能带别的影片缩略图；没有本文番号痕迹就不取。
    if (html.indexOf("fc2-ppv-" + digits.toLowerCase()) < 0) return null;
    var thumbs = ctx.html.select(html, 'meta[itemprop="thumbnailUrl"]');
    if (!thumbs.length) return null;
    var url = trim((thumbs[0].attrs || {}).content || "");
    if (url.indexOf("http") !== 0) return null;
    return url;
  }

  function fetchMovie(ctx, input) {
    var t0 = Date.now();
    function remaining() {
      return BUDGET_MS - (Date.now() - t0);
    }

    var rawDvd = input && input.dvdId ? String(input.dvdId) : "";
    var digits = extractDigits(rawDvd);
    if (!digits) {
      throw new Error("E_INVALID_ARGUMENT: 无法解析 FC2 番号: " + rawDvd);
    }
    var canonicalId = trim(rawDvd) || "FC2-PPV-" + digits;
    ctx.log.info("FC2 iQQTV+JAVBIT 刮削开始", canonicalId);

    // 1. 主力源 iQQTV 先行（命中率与封面质量最高），预算优先留给它。
    var iq = null;
    var iqqtvMiss = false;
    var iqqtvErr = null;
    var searchUrl = IQQTV_BASE + "/jp/search.php?kw=" + encodeURIComponent(digits);
    try {
      var sTimeout = Math.min(3800, Math.max(800, remaining() - 2200));
      var sResp = httpGet(ctx, searchUrl, sTimeout, IQQTV_BASE + "/jp/");
      var matches = findIqqtvMatches(ctx, String(sResp.body || ""), digits);
      if (!matches.length) {
        iqqtvMiss = true;
      } else {
        for (var i = 0; i < matches.length && i < 2; i++) {
          if (i > 0 && remaining() < 1600) break;
          try {
            var dTimeout = Math.min(3600, Math.max(800, remaining() - (iqqtvMiss ? 800 : 1200)));
            var dResp = httpGet(ctx, matches[i].detailUrl, dTimeout, searchUrl);
            var parsed = parseIqqtvDetail(ctx, String(dResp.body || ""), digits, matches[i]);
            if (parsed && parsed.title) {
              iq = parsed;
              break;
            }
          } catch (e2) {
            ctx.log.warn("iQQTV 候选详情请求失败", String(digits), errMsg(e2));
          }
        }
        // 有精确候选但详情全部超时/失败，不算“确认未收录”。
        if (!iq) iqqtvMiss = false;
      }
    } catch (e1) {
      iqqtvErr = errMsg(e1);
      ctx.log.warn("iQQTV 搜索暂不可用，转 JAVBIT", canonicalId, iqqtvErr);
    }

    // 2. JAVBIT 补全原标题/卖家/販売日/评分，或作为兜底主源；只在预算充裕时调用。
    var jb = null;
    var jbMiss = false;
    var jbErr = null;
    if (remaining() >= 1500) {
      try {
        jb = fetchJavbit(ctx, digits, Math.min(3200, remaining() - 700));
        if (jb && jb.confirmedMiss) {
          jbMiss = true;
          jb = null;
        }
      } catch (e3) {
        if (isHttp404(e3)) {
          jbMiss = true;
        } else {
          jbErr = errMsg(e3);
          ctx.log.warn("JAVBIT 暂不可用（网络类错误，不当作未收录）", canonicalId, jbErr);
        }
      }
    } else {
      ctx.log.warn("剩余预算不足以请求 JAVBIT，跳过补充源", canonicalId, String(remaining()));
    }

    // 3. 封面兜底：javjavhd（470194 若只拿到小占位图也不强求，有 iQQTV 封面时不会走到这里）。
    var poster = (iq && iq.poster) || null;
    if (!poster && remaining() >= 1200) {
      try {
        poster = fetchJavjavhdPoster(ctx, digits, Math.min(2500, remaining() - 500));
      } catch (_) {}
    }

    // 4. 标题合并：JAVBIT 卖家原标题更完整（保留全角空格与促销语），缺失时用 iQQTV。
    var title = (jb && jb.title) || (iq && iq.title) || null;
    if (!title) {
      // 只有两个源都明确查无此片时才报 E_NOT_FOUND；网络异常必须如实报 E_NETWORK 让上层重试。
      var confirmedAbsent = (iqqtvMiss && (jbMiss || !jbErr)) || (jbMiss && iqqtvMiss);
      if (!confirmedAbsent) {
        throw new Error(
          "E_NETWORK: 数据源网络请求失败或超时（非番号未收录）: " + canonicalId +
            " [iQQTV: " + (iqqtvErr || (iqqtvMiss ? "无匹配" : "详情未取到")) +
            "; JAVBIT: " + (jbErr || (jbMiss ? "HTTP 404" : "预算内未请求")) + "]"
        );
      }
      throw new Error("E_NOT_FOUND: iQQTV 与 JAVBIT 均未收录番号 " + canonicalId);
    }

    var releaseDate = (jb && jb.releaseDate) || (iq && iq.releaseDate) || null;
    var studio = (jb && jb.studio) || (iq && iq.company) || null;
    var durationMin = (iq && iq.durationMin) || (jb && jb.durationMin) || null;
    var plot = (iq && iq.plot) || null;

    var assets = [];
    if (poster) {
      assets.push({ kind: "poster", url: poster, referer: IQQTV_BASE + "/", order: 0 });
    }
    if (iq && iq.stills) {
      for (var s = 0; s < iq.stills.length; s++) {
        assets.push({
          kind: "still",
          url: iq.stills[s],
          referer: IQQTV_BASE + "/",
          filename: "still-" + ("0" + (s + 1)).slice(-2) + ".jpg",
          order: s
        });
      }
    }

    var result = {
      dvdId: canonicalId,
      title: title,
      titleJa: title,
      titleZh: null,
      plot: plot,
      releaseDate: releaseDate,
      durationMin: durationMin,
      studio: studio,
      label: null,
      series: null,
      director: null,
      rating: jb && typeof jb.rating === "number" ? jb.rating : null,
      actresses: [],
      genres: iq ? iq.genres : [],
      assets: assets
    };
    ctx.log.info(
      "FC2 iQQTV+JAVBIT 命中",
      canonicalId,
      "elapsedMs=" + String(Date.now() - t0),
      poster ? "poster=ok" : "poster=none",
      "stills=" + (iq && iq.stills ? iq.stills.length : 0)
    );
    return result;
  }

  globalThis.fetchMovie = fetchMovie;
})();
