// ==UserScript==
// @id          tokyo-hot
// @name        Tokyo Hot · 官方站（脚本）
// @version     1.0.1
// @author      media-studio
// @description 按作品番号刮削 Tokyo Hot 的 MA 和 N 系列，核对详情番号后提取日文资料和图片
// @sourceType  scraper
// @apiVersion  1
// @supports    standard,tokyo_hot
// @domain      tokyo-hot.com
// @permission  http
// @priority    20
// @interval    3000
// @mode        primary
// @entry       fetchMovie
// ==/UserScript==

const ORIGIN = "https://my.tokyo-hot.com";
const SITE_URL = /^https:\/\/(?:[a-z0-9-]+\.)*tokyo-hot\.com\//i;
const CODE_FIELD = ["作品番号", "商品番号", "品番", "Product ID"];

function siteCode(value) {
  const text = String(value || "").trim().toLowerCase();
  const ma = /^ma[-_]?(\d{4})$/.exec(text);
  if (ma) return "ma" + ma[1];
  return /^n\d{3,4}$/.test(text) ? text : null;
}

function request(ctx, url) {
  let response;
  try {
    response = ctx.http.get(url, { timeoutMs: 8000 });
  } catch (error) {
    // mediaStudio 的联网通道会在返回响应前把 404 和 410 转成宿主错误。
    if ((error.code === "E_BLOCKED" && /\bHTTP 404\b/.test(error.message)) ||
        (error.code === "E_NETWORK" && /\bHTTP 410\b/.test(error.message))) return null;
    throw error;
  }
  if (response.status === 404 || response.status === 410) return null;
  if ([401, 403, 429].includes(response.status) ||
      /<title[^>]*>\s*(?:Just a moment|Access Denied)|cf-chl-/i.test(response.body)) {
    throw new Error("E_BLOCKED: Tokyo Hot 访问受限");
  }
  if (response.status < 200 || response.status >= 300) {
    throw new Error("E_NETWORK: Tokyo Hot HTTP " + response.status);
  }
  return response.body ? response : null;
}

function absoluteSiteUrl(value, page) {
  const href = String(value || "").trim();
  if (!href || /[\s\\]/.test(href) || /^[?#]/.test(href)) return null;
  const origin = /^https:\/\/[^/]+/i.exec(page)?.[0];
  let url = href;
  if (href.startsWith("//")) {
    url = "https:" + href;
  } else if (/^https?:\/\//i.test(href)) {
    url = href.replace(/^http:/i, "https:");
  } else if (href.startsWith("/")) {
    url = origin + href;
  } else if (href.includes(":")) {
    return null;
  } else {
    url = page.split(/[?#]/)[0].replace(/[^/]*$/, "") + href;
  }
  return SITE_URL.test(url) ? url : null;
}

function releaseDate(value) {
  const match = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(value || "");
  if (!match) return null;
  const date = match[1] + "-" + match[2].padStart(2, "0") + "-" + match[3].padStart(2, "0");
  const parsed = new Date(date);
  return !isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

function durationMinutes(value) {
  const time = /^(\d{1,2}):([0-5]\d):[0-5]\d$/.exec(value || "");
  if (time) return Number(time[1]) * 60 + Number(time[2]) || null;
  const minutes = /^(\d{1,3})\s*(?:分|min(?:utes?)?)$/i.exec(value || "");
  return minutes ? Number(minutes[1]) || null : null;
}

function detail(ctx, page, code, dvdId) {
  const select = selector => ctx.html.select(page.body, selector);
  const clean = value => String(value || "").replace(/\s+/g, " ").trim();
  const text = selector => clean(select(selector)[0]?.text);
  const attr = (selector, name) => select(selector)[0]?.attrs[name];
  const scopes = ["#main .infowrapper dl", "#main dl.info"];
  const scope = scopes.find(selector => select(selector).length === 1);
  if (!scope) return null;

  const fields = new Map();
  let label = "";
  let index = 0;
  for (const node of select(scope + " dt, " + scope + " dd")) {
    if (node.tag === "dt") {
      label = clean(node.text).replace(/[:：]$/, "").trim();
    } else {
      index += 1;
      if (label) {
        if (fields.has(label) && CODE_FIELD.includes(label)) return null;
        fields.set(label, { text: clean(node.text), index });
      }
      label = "";
    }
  }

  const numbers = CODE_FIELD.map(name => fields.get(name)).filter(Boolean);
  if (!numbers.length || numbers.some(field => siteCode(field.text) !== code)) return null;

  const field = (...names) => names.map(name => fields.get(name)?.text).find(Boolean) || null;
  const list = (name, separator) => {
    const value = fields.get(name);
    if (!value) return [];
    const links = select(scope + " dd:nth-of-type(" + value.index + ") a")
      .map(node => clean(node.text)).filter(Boolean);
    return links.length ? links : value.text.split(separator).map(clean).filter(Boolean);
  };

  const title = text("#main .contents > h2") || clean(attr('meta[property="og:title"]', "content"));
  if (!title) throw new Error("E_PARSE: Tokyo Hot 详情缺少标题");

  const gallery = select('#main a[rel="cap"][href]');
  const stills = [...new Set(gallery.map(node => absoluteSiteUrl(node.attrs.href, page.url))
    .filter(Boolean))];
  const galleryThumbnails = select('#main a[rel="cap"] img')
    .flatMap(node => [node.attrs.src, node.attrs["data-original"]])
    .map(value => absoluteSiteUrl(value, page.url)).filter(Boolean)
  const imagePath = url => url.split(/[?#]/)[0];
  const stillPaths = new Set(stills.concat(galleryThumbnails).map(imagePath));
  const coverUrl = value => {
    const url = absoluteSiteUrl(value, page.url);
    if (!url) return null;
    const path = imagePath(url);
    return /\/scap\//i.test(path) || stillPaths.has(path) ? null : url;
  };
  const packageImages = select("#main li.package a[href]")
    .map(node => coverUrl(node.attrs.href)).filter(Boolean);
  // 新版详情从播放器标记公开同一作品的目录图，目录页也使用该 list_image。
  const catalogCover = select("[data-sample-player][data-content-id][data-poster]")
    .filter(node => siteCode(node.attrs["data-content-id"]) === code)
    .map(node => coverUrl(node.attrs["data-poster"]))
    .find(url => url && imagePath(url).toLowerCase().includes("/media/" + code + "/list_image/"));
  const poster = packageImages.find(url => /(?:L\.jpg(?:[?#]|$)|jacket)/i.test(url)) ||
    packageImages.find(url => /(?:vb?\.jpg(?:[?#]|$)|package)/i.test(url)) ||
    catalogCover || coverUrl(attr("#main li.package img[src]", "src"));
  const assets = poster ? [{ kind: "poster", url: poster, referer: page.url }] : [];
  for (const url of stills.slice(0, 20)) assets.push({ kind: "still", url, referer: page.url });

  return {
    dvdId,
    cid: code,
    title,
    titleJa: title,
    plot: text("#main .sentence") || null,
    studio: "Tokyo Hot",
    label: field("レーベル", "Label"),
    series: field("シリーズ", "Series"),
    releaseDate: releaseDate(field("配信開始日", "配信日", "Release")),
    durationMin: durationMinutes(field("収録時間", "再生時間", "Length", "Runtime")),
    actresses: [...new Set(list("出演者", /[,、，]/).concat(list("Model", /[,、，]/)))]
      .filter(name => !/^(?:不明|未知|unknown)$/i.test(name)),
    genres: [...new Set(list("プレイ内容", /[\s,、，]+/).concat(list("タグ", /[\s,、，]+/)))],
    assets,
  };
}

function searchDetailUrl(ctx, page, code) {
  const select = selector => ctx.html.select(page.body, selector);
  const lists = "#main > ul";
  for (const listIndex of select(lists).keys()) {
    const rows = lists + ":nth-of-type(" + (listIndex + 1) + ") > li";
    for (const [index, row] of select(rows).entries()) {
      const number = /(?:作品番号|Product ID)\s*[:：]\s*([a-z\d_-]+)/i.exec(row.text)?.[1];
      if (siteCode(number) !== code) continue;
      const links = select(rows + ":nth-of-type(" + (index + 1) + ") a[href]");
      const urls = links.map(link => absoluteSiteUrl(link.attrs.href, page.url));
      const url = urls.find(value => value && /^https:\/\/[^/]+\/product\/[a-z0-9_-]+\/?(?:[?#]|$)/i.test(value));
      if (url) return url;
    }
  }
  return null;
}

globalThis.fetchMovie = function (ctx, input) {
  const code = siteCode(input?.dvdId);
  if (!code) throw new Error("E_NOT_FOUND: Tokyo Hot MA 或 N 系列番号未命中");
  const dvdId = code.startsWith("ma") ? "MA-" + code.slice(2) : code.toUpperCase();
  const directUrl = ORIGIN + "/product/" + code + "/?lang=ja";
  const directPage = request(ctx, directUrl);
  const direct = directPage && detail(ctx, directPage, code, dvdId);
  if (direct) return direct;

  // 站内路径 ID 与作品番号可能不同，搜索只跟随明示同号的条目。
  const searchUrl = ORIGIN + "/product/?q=" + code + "&x=0&y=0&lang=ja";
  const results = request(ctx, searchUrl);
  const candidateUrl = results && searchDetailUrl(ctx, results, code);
  if (candidateUrl && candidateUrl !== directUrl && candidateUrl !== directPage?.url) {
    const candidate = request(ctx, candidateUrl);
    const movie = candidate && detail(ctx, candidate, code, dvdId);
    if (movie) return movie;
  }
  throw new Error("E_NOT_FOUND: Tokyo Hot 详情未确认作品番号 " + code);
};
