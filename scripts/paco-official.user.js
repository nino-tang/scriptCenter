// ==UserScript==
// @id          paco-official
// @name        PACOPACOMAMA · 官方站（脚本）
// @version     1.0.0
// @author      media-studio
// @description PACOPACOMAMA 官方站刮削：movie_details API 取日文标题、发行日期、时长、女优、类别、系列与简介，movie_galleries 取公开高清剧照，附官方封面与预览视频
// @sourceType  scraper
// @apiVersion  1
// @supports    date_code
// @domain      www.pacopacomama.com
// @permission  http, log
// @priority    5
// @interval    3000
// @mode        primary
// @entry       fetchMovie
// ==/UserScript==
//
// 说明：
//  1. PACOPACOMAMA 的 DateCode 番号（如 052011_373）在 mediaStudio 中归一为
//     dvdId=052011-373、cid=052011_373；官方接口只接受下划线写法：
//     /dyn/phpauto/movie_details/movie_id/{YYMMDD_NNN}.json
//     /dyn/phpauto/movie_galleries/movie_id/{YYMMDD_NNN}.json
//  2. 必须校验返回的 MovieID 与目标番号完全一致（含前导零），不存在返回 404；
//     其它 DateCode 厂商（如 1Pondo）的番号在官方接口通常 404，不会误命中。
//  3. 官方 movie_galleries 中 Protected=true 的图片没有公开大图（只能取到 80px 预览），
//     因此只收集 Protected=false 的公开高清 gallery（最大 20 张）；封面取 ThumbHigh，
//     预览视频取 SampleFiles 最高画质（如 720p.mp4，不下载，仅登记资产 URL）。

(function () {
  "use strict";

  var BASE = "https://www.pacopacomama.com";
  var MAX_STILLS = 20;

  function trim(value) {
    return String(value === null || value === undefined ? "" : value).trim();
  }

  function collapse(text) {
    return trim(String(text || "").replace(/\s+/g, " "));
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
    return collapse(decodeEntities(String(html).replace(/<[^>]*>/g, " ")));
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
          dashed: match[1] + "-" + match[2],
          underscore: match[1] + "_" + match[2],
          digits: match[1] + match[2]
        };
      }
    }
    return null;
  }

  function extractDate(text) {
    var match = /([0-9]{4}-[0-9]{2}-[0-9]{2})/.exec(String(text || ""));
    return match ? match[1] : null;
  }

  function absoluteUrl(url) {
    var text = trim(url);
    if (!text) {
      return "";
    }
    if (text.indexOf("//") === 0) {
      return "https:" + text;
    }
    if (/^http:\/\//i.test(text)) {
      return "https://" + text.replace(/^http:\/\//i, "");
    }
    if (text.charAt(0) === "/") {
      return BASE + text;
    }
    return text;
  }

  function uniquePlain(values, skipTechnical) {
    var seen = {};
    var out = [];
    for (var i = 0; i < values.length; i += 1) {
      var value = collapse(stripTags(values[i]));
      if (!value) {
        continue;
      }
      var key = value.toLowerCase();
      if (skipTechnical && /^(?:[0-9]{3,4}p|hd|fhd|4k|8k)$/i.test(value)) {
        continue;
      }
      if (!seen[key]) {
        seen[key] = true;
        out.push(value);
      }
    }
    return out;
  }

  function looksBlocked(body) {
    var text = String(body || "");
    return text.indexOf("Just a moment") >= 0 || text.indexOf("cf-challenge") >= 0;
  }

  function request(url, timeoutMs, stage) {
    var resp = ctx.http.get(url, { timeoutMs: timeoutMs });
    var status = resp && typeof resp.status === "number" ? resp.status : 0;
    if (status === 404 || status === 410) {
      throw new Error("E_NOT_FOUND: PACOPACOMAMA " + stage + "返回 HTTP " + status);
    }
    if (status === 403 || status === 429) {
      throw new Error("E_BLOCKED: PACOPACOMAMA " + stage + "返回 HTTP " + status);
    }
    if (status < 200 || status >= 300) {
      throw new Error("E_NETWORK: PACOPACOMAMA " + stage + "返回 HTTP " + status);
    }
    if (looksBlocked(resp.body)) {
      throw new Error("E_BLOCKED: PACOPACOMAMA " + stage + "触发人机验证");
    }
    return resp;
  }

  function parseJson(body, stage) {
    try {
      return JSON.parse(String(body || ""));
    } catch (err) {
      throw new Error("E_PARSE: PACOPACOMAMA " + stage + " JSON 解析失败");
    }
  }

  function fetchMovie(ctx, input) {
    var code = extractCode(input);
    if (!code) {
      throw new Error("E_INVALID_ARGUMENT: 无法从输入识别 DateCode 番号（应为 YYMMDD_NNN）");
    }
    var pageUrl = BASE + "/movies/" + code.underscore + "/";
    var detailUrl = BASE + "/dyn/phpauto/movie_details/movie_id/" + code.underscore + ".json";
    ctx.log.info("PACOPACOMAMA / 官方站查询", code.dashed);

    var detailResp = request(detailUrl, 6000, "详情接口");
    var movie = parseJson(detailResp.body, "详情接口");
    if (!movie || typeof movie !== "object") {
      throw new Error("E_PARSE: PACOPACOMAMA 详情接口返回非对象");
    }
    var movieId = trim(movie.MovieID);
    if (!movieId || movieId.toUpperCase() !== code.underscore.toUpperCase()) {
      throw new Error("E_NOT_FOUND: PACOPACOMAMA 官方番号不匹配：" + (movieId || "(空)"));
    }

    var rawTitle = collapse(movie.Title);
    if (!rawTitle) {
      throw new Error("E_PARSE: PACOPACOMAMA 详情接口缺少 Title");
    }
    var releaseDate = extractDate(movie.Release);
    var durationSec = parseInt(movie.Duration, 10);
    var durationMin = !isNaN(durationSec) && durationSec > 0 ? Math.round(durationSec / 60) : null;

    var actresses = [];
    if (Object.prototype.toString.call(movie.ActressesJa) === "[object Array]") {
      for (var a = 0; a < movie.ActressesJa.length; a += 1) {
        var name = collapse(stripTags(movie.ActressesJa[a]));
        if (name && actresses.indexOf(name) < 0) {
          actresses.push(name);
        }
      }
    }
    if (actresses.length === 0 && trim(movie.Actor)) {
      actresses.push(collapse(stripTags(movie.Actor)));
    }

    var genres = uniquePlain(
      Object.prototype.toString.call(movie.UCNAME) === "[object Array]" ? movie.UCNAME : [],
      true
    );

    var assets = [];
    var poster = absoluteUrl(movie.ThumbHigh || movie.ThumbMed || movie.ThumbLow || movie.MovieThumb);
    if (poster) {
      assets.push({
        kind: "poster",
        url: poster,
        referer: pageUrl,
        filename: "poster.jpg",
        order: assets.length
      });
    }

    if (!movie.SampleExcludeFlag && Object.prototype.toString.call(movie.SampleFiles) === "[object Array]" && movie.SampleFiles.length > 0) {
      var sample = movie.SampleFiles[movie.SampleFiles.length - 1];
      var previewUrl = sample && sample.URL ? absoluteUrl(sample.URL) : "";
      if (previewUrl) {
        assets.push({
          kind: "preview",
          url: previewUrl,
          referer: pageUrl,
          filename: "preview.mp4",
          order: assets.length
        });
      }
    }

    var stillCount = 0;
    var galleryUrl = BASE + "/dyn/phpauto/movie_galleries/movie_id/" + code.underscore + ".json";
    try {
      var galleryResp = request(galleryUrl, 3000, "图库接口");
      var gallery = parseJson(galleryResp.body, "图库接口");
      var rows = gallery && Object.prototype.toString.call(gallery.Rows) === "[object Array]" ? gallery.Rows : [];
      for (var i = 0; i < rows.length && stillCount < MAX_STILLS; i += 1) {
        var row = rows[i];
        if (!row || row.Protected === true) {
          continue;
        }
        var filename = trim(row.Filename);
        if (!filename || !/\.(?:jpe?g|png|webp)$/i.test(filename)) {
          continue;
        }
        stillCount += 1;
        var num = stillCount < 10 ? "0" + stillCount : String(stillCount);
        assets.push({
          kind: "still",
          url: BASE + "/assets/sample/" + code.underscore + "/l/" + encodeURIComponent(filename),
          referer: pageUrl,
          filename: "still-" + num + ".jpg",
          order: assets.length
        });
      }
    } catch (err) {
      ctx.log.warn("PACOPACOMAMA / 官方站图库抓取失败，仅返回封面与预览", String(err && err.message ? err.message : err));
    }

    var rating = typeof movie.AvgRating === "number" && isFinite(movie.AvgRating) && movie.AvgRating > 0
      ? Math.round(movie.AvgRating * 100) / 100
      : null;
    var plot = collapse(movie.Desc);
    var series = collapse(movie.Series);
    var title = rawTitle;

    ctx.log.info(
      "PACOPACOMAMA / 官方站命中",
      code.dashed,
      title,
      releaseDate,
      durationMin,
      "女优=" + actresses.length,
      "类别=" + genres.length,
      "剧照=" + stillCount
    );

    return {
      dvdId: code.dashed,
      title: title,
      titleZh: null,
      titleJa: title,
      plot: plot || null,
      releaseDate: releaseDate,
      durationMin: durationMin,
      studio: "Pacopacomama",
      label: "Pacopacomama",
      series: series || null,
      director: null,
      rating: rating,
      actresses: actresses,
      genres: genres,
      assets: assets
    };
  }

  globalThis.fetchMovie = fetchMovie;
})();