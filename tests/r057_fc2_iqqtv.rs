// Copy to mediaStudio's crates/scripts/tests as r057_fc2_iqqtv.rs before running
//! `cargo test -p media-scripts --test r057_fc2_iqqtv`. Add `-- --ignored --nocapture`
//! to verify live against iQQTV / JAVBIT (uses system proxy env or FC2_PROXY override).

use std::{path::PathBuf, sync::Arc};

use media_scrape::{AssetKind, AvId, Source, SourceError};
use media_scripts::{
    movie_from_output, parse_manifest, source_error_from_script, RunLimits, ScriptSource, StaticHttp,
};

const SCRIPT: &str = include_str!("../../../scriptCenter/scripts/fc2-iqqtv.user.js");

fn source() -> ScriptSource {
    let path = PathBuf::from("../../scriptCenter/scripts/fc2-iqqtv.user.js");
    let manifest = parse_manifest(SCRIPT, "fc2-iqqtv", path).unwrap();
    assert!(manifest.declares_scraper_protocol());
    assert!(manifest.is_auto_eligible());
    assert_eq!(manifest.supports, ["fc2"]);
    assert_eq!(manifest.domains, vec!["iqqtv.net", "javbit.net", "javjavhd.com"]);
    ScriptSource::new(manifest, SCRIPT, RunLimits::default()).unwrap()
}

fn av_id(dvd: &str) -> AvId {
    AvId {
        dvd_id: dvd.to_string(),
        cid: None,
        kind: media_idparse::IdKind::Fc2,
        flags: Vec::new(),
    }
}

async fn replay(dvd: &str, pages: StaticHttp) -> Result<media_scrape::RawMovie, SourceError> {
    let src = source();
    let id = av_id(dvd);
    let outcome = src
        .run_once(Arc::new(pages), &id, &serde_json::json!({}))
        .await
        .map_err(source_error_from_script)?;
    movie_from_output("fc2-iqqtv", &id, &outcome.output, &outcome.assets)
        .map_err(|e| SourceError::Parse { message: e.to_string() })
}

fn fixture(name: &str) -> String {
    let path = format!("{}/tests/fixtures/fc2/{}", env!("CARGO_MANIFEST_DIR"), name);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("missing fixture {path}: {e}"))
}

fn routes_for(num: &str) -> StaticHttp {
    let detail = fixture(&format!("iqqtv_detail_{num}.html"));
    let uuid = detail
        .split("player.php?uuid=")
        .nth(1)
        .unwrap()
        .split('&')
        .next()
        .unwrap()
        .to_string();
    StaticHttp::new()
        .with_route(
            format!("https://iqqtv.net/jp/search.php?kw={num}"),
            200,
            fixture(&format!("iqqtv_search_{num}.html")),
        )
        .with_route(
            format!("https://iqqtv.net/jp/player.php?uuid={uuid}&cat=19"),
            200,
            detail,
        )
        .with_route(
            format!("https://javbit.net/fc2-ppv-{num}/"),
            200,
            fixture(&format!("javbit_{num}.html")),
        )
}

#[tokio::test]
async fn fc2_470194_full_fields_from_fixtures() {
    let movie = replay("FC2-PPV-470194", routes_for("470194")).await.unwrap();
    assert_eq!(
        movie.title.as_deref(),
        Some("【素人動画】第45弾　恥ずかしがり屋でも吹いちゃうまゆちゃんとトキメクえっち！")
    );
    assert_eq!(movie.title_ja, movie.title);
    assert_eq!(movie.release_date.as_deref(), Some("2016-11-22"));
    assert_eq!(movie.studio.as_deref(), Some("ヤル男"));
    assert_eq!(movie.duration_min, Some(56));
    assert_eq!(movie.rating, Some(10.0));
    assert!(movie.plot.as_deref().unwrap_or("").contains("ヤル男です"));
    assert!(movie.genres.contains(&"無修正".to_string()));
    assert!(movie.genres.contains(&"中出し".to_string()));

    let posters: Vec<_> = movie.assets.iter().filter(|a| a.kind == AssetKind::Poster).collect();
    assert_eq!(posters.len(), 1);
    assert!(posters[0].url.starts_with("https://iqqtv.net/preview/80/b/7OSA1kc666N-800.jpg"));
    let stills: Vec<_> = movie.assets.iter().filter(|a| a.kind == AssetKind::Still).collect();
    assert_eq!(stills.len(), 6);
    assert!(stills.iter().all(|s| s.url.contains("/images/") && s.referer.is_some()));
}

#[tokio::test]
async fn fc2_other_numbers_and_prefix_confusion_protection() {
    for num in ["4413648", "4101954", "3363283"] {
        let movie = replay(&format!("FC2-PPV-{num}"), routes_for(num)).await.unwrap();
        assert!(movie.title.is_some());
        assert!(movie.studio.is_some());
        assert_eq!(movie.assets.iter().filter(|a| a.kind == AssetKind::Poster).count(), 1);
        assert!(movie.assets.iter().any(|a| a.kind == AssetKind::Still));
    }

    // 搜索页含 4701919/4701961 等前缀相近番号（且 470194 排在最后）：必须只命中精确的 470194。
    let id = av_id("FC2-PPV-470194");
    let src = source();
    let only_iqqtv = StaticHttp::new()
        .with_route(
            "https://iqqtv.net/jp/search.php?kw=470194",
            200,
            fixture("iqqtv_search_47019.html"),
        )
        .with_route(
            "https://iqqtv.net/jp/player.php?uuid=7OSA1kc666N&cat=19",
            200,
            fixture("iqqtv_detail_470194.html"),
        );
    let outcome = src.run_once(Arc::new(only_iqqtv), &id, &serde_json::json!({})).await.unwrap();
    let raw = movie_from_output("fc2-iqqtv", &id, &outcome.output, &outcome.assets).unwrap();
    assert!(raw.title.as_deref().unwrap().contains("第45弾"));

    // 不存在的番号必须返回 NotFound，不能拿前缀匹配或空结果充数
    let not_found_pages = StaticHttp::new()
        .with_route("https://iqqtv.net/jp/search.php?kw=99999999", 200, fixture("iqqtv_search_99999999.html"))
        .with_route("https://javbit.net/fc2-ppv-99999999/", 404, "Not Found");
    let err = replay("FC2-PPV-99999999", not_found_pages).await.unwrap_err();
    assert!(matches!(err, SourceError::NotFound { .. }), "unexpected: {err}");
}

#[tokio::test]
async fn javbit_alone_still_succeeds_with_cover_fallback() {
    let pages = StaticHttp::new()
        .with_route("https://javbit.net/fc2-ppv-470194/", 200, fixture("javbit_470194.html"))
        .with_route(
            "https://javjavhd.com/porn/fc2-ppv-470194/",
            200,
            fixture("javjavhd_470194.html"),
        );
    let movie = replay("FC2-PPV-470194", pages).await.unwrap();
    assert!(movie.title.as_deref().unwrap().contains("第45弾"));
    assert_eq!(movie.release_date.as_deref(), Some("2016-11-22"));
    assert_eq!(movie.studio.as_deref(), Some("ヤル男"));
}


#[tokio::test]
async fn network_timeout_is_not_reported_as_not_found() {
    // 复现任务 269 场景：JAVBIT 慢/超时，iQQTV 也超时。脚本必须如实抛网络类错误（可重试），
    // 绝不能谎报 E_NOT_FOUND，也不能超过 10s 沙箱预算被硬杀成 Timeout。
    struct SlowNet;
    impl media_scripts::HostHttp for SlowNet {
        fn get(&self, _r: &media_scripts::HttpRequest) -> Result<media_scripts::HttpResponse, media_scripts::HostHttpError> {
            std::thread::sleep(std::time::Duration::from_millis(2400));
            Err(media_scripts::HostHttpError::network("脚本 HTTP 请求超时", true))
        }
        fn post_form(&self, _r: &media_scripts::HttpRequest, _f: &[(String, String)]) -> Result<media_scripts::HttpResponse, media_scripts::HostHttpError> {
            Err(media_scripts::HostHttpError::network("unsupported", false))
        }
    }
    let src = source();
    let id = av_id("FC2-PPV-470194");
    let outcome = src.run_once(Arc::new(SlowNet), &id, &serde_json::json!({})).await;
    let err = outcome.expect_err("超时应当返回 Err");
    let se = source_error_from_script(err);
    assert!(matches!(se, SourceError::Network { .. }), "network failure must map to SourceError::Network, got {se}");
}

#[test]
fn confirmed_404_on_javbit_still_uses_iqqtv() {
    let num = "470194";
    let detail = fixture("iqqtv_detail_470194.html");
    let uuid = detail.split("player.php?uuid=").nth(1).unwrap().split('&').next().unwrap();
    let pages = StaticHttp::new()
        .with_route(format!("https://iqqtv.net/jp/search.php?kw={num}"), 200, fixture("iqqtv_search_470194.html"))
        .with_route(format!("https://iqqtv.net/jp/player.php?uuid={uuid}&cat=19"), 200, detail)
        .with_route(format!("https://javbit.net/fc2-ppv-{num}/"), 404, "Not Found");
    let rt = tokio::runtime::Runtime::new().unwrap();
    let movie = rt.block_on(replay("FC2-PPV-470194", pages)).unwrap();
    assert!(movie.title.as_deref().unwrap().contains("第45弾"));
    assert_eq!(movie.release_date.as_deref(), Some("2016-11-22"));
}

#[tokio::test]
async fn non_fc2_kind_is_not_supported() {
    let src = source();
    let mut std_id = av_id("SSIS-001");
    std_id.kind = media_idparse::IdKind::Standard;
    assert!(!src.supports(&std_id));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "live network via system proxy"]
async fn live_fc2_numbers_via_system_proxy() {
    use media_scrape::{HttpClient, HttpConfig, RequestOptions};
    use media_scripts::{HostHttp, HostHttpError, HttpRequest, HttpResponse};
    use std::time::Duration;

    struct ProxyHostHttp {
        handle: tokio::runtime::Handle,
        client: HttpClient,
    }
    impl HostHttp for ProxyHostHttp {
        fn get(&self, request: &HttpRequest) -> Result<HttpResponse, HostHttpError> {
            let client = &self.client;
            let opts = RequestOptions {
                headers: request.headers.clone(),
                ..RequestOptions::default()
            };
            let result = tokio::task::block_in_place(|| self.handle.block_on(client.get_text(&request.url, &opts)));
            match result {
                Ok(body) => Ok(HttpResponse { status: 200, body, redirects_followed: 0 }),
                Err(SourceError::NotFound { message }) => Err(HostHttpError::blocked(message)),
                Err(e) => Err(HostHttpError::network(e.to_string(), true)),
            }
        }
        fn post_form(&self, _r: &HttpRequest, _f: &[(String, String)]) -> Result<HttpResponse, HostHttpError> {
            Err(HostHttpError::network("unsupported", false))
        }
    }

    let handle = tokio::runtime::Handle::current();
    let proxy = std::env::var("FC2_PROXY").unwrap_or_else(|_| "http://127.0.0.1:17890".into());
    let config = HttpConfig {
        proxy: Some(proxy),
        timeout: Duration::from_secs(15),
        max_retries: 1,
        default_min_interval: Duration::from_millis(300),
        ..HttpConfig::default()
    };
    let client = HttpClient::new(config).unwrap();
    let transport: Arc<dyn media_scripts::HostHttp> = Arc::new(ProxyHostHttp { handle, client });
    let src = source();

    for num in ["FC2-PPV-470194", "FC2-PPV-4413648", "FC2-PPV-4101954", "FC2-PPV-3363283", "FC2-PPV-99999999"] {
        let id = av_id(num);
        let res = src.run_once(Arc::clone(&transport), &id, &serde_json::json!({})).await;
        match res {
            Ok(out) => {
                let raw = movie_from_output("fc2-iqqtv", &id, &out.output, &out.assets).unwrap();
                eprintln!(
                    "LIVE {num} OK: title={:?} date={:?} studio={:?} dur={:?} rating={:?} genres={} posters={} stills={}",
                    raw.title, raw.release_date, raw.studio, raw.duration_min, raw.rating, raw.genres.len(),
                    raw.assets.iter().filter(|a| a.kind == AssetKind::Poster).count(),
                    raw.assets.iter().filter(|a| a.kind == AssetKind::Still).count()
                );
                if num == "FC2-PPV-99999999" {
                    panic!("99999999 should not hit!");
                }
            }
            Err(e) => {
                let se = source_error_from_script(e);
                eprintln!("LIVE {num} ERR: {se}");
                assert!(num == "FC2-PPV-99999999", "expected {num} to hit");
            }
        }
    }
}
