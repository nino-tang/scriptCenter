//! 在 mediaStudio 的 crates/scripts/tests 下临时链接本文件，运行
//! cargo test -p media-scripts --test heyzo。加 -- --ignored --nocapture 可实测公开网页，
//! 如需代理通过 HEYZO_TEST_PROXY 指定，不修改应用配置或数据库。
use media_scrape::{
    fetch_movie, AvId, FetchOptions, HealthTracker, HttpClient, HttpConfig, MergePolicy, Registry,
    Source, SourceCtx,
};
use media_scripts::{parse_manifest, RunLimits, Sandbox, ScriptSource, StaticHttp};
use serde_json::{json, Value};
use std::{path::Path, sync::Arc, time::Duration};

const SITES: [&str; 3] = ["javmenu", "ggjav", "javdb"];
fn script(site: &str) -> (ScriptSource, String) {
    let id = format!("heyzo-{site}");
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join(format!("../../scriptCenter/scripts/{id}.user.js"));
    let js = std::fs::read_to_string(&path).unwrap();
    let manifest = parse_manifest(&js, &id, path).unwrap();
    assert!(manifest.is_auto_eligible());
    assert_eq!(manifest.supports, ["heyzo"]);
    let src = ScriptSource::new(manifest, &js, RunLimits::default()).unwrap();
    (src, js)
}

fn pages(site: &str, code: &str, found: &str) -> StaticHttp {
    let http = StaticHttp::new();
    match site {
        "javmenu" => http.with_route(format!("https://javmenu.com/zh/{code}"),200,
            format!(r#"<h1 class="display-5"><strong>Sample 免费AV在线看</strong></h1>
            <div class="left-wrapper"><div class="card-body"><div class="code">番号: {found}</div>
            <div class="d-flex">发佈于: 2017-05-28</div><div class="d-flex">时长: 64分钟</div>
            <a class="actress">A</a><a class="actress">A</a></div></div><aside>{code}</aside>"#)),
        "ggjav" => http.with_route(format!("https://ggjav.com/main/search?string={}",code.to_lowercase()),200,
            format!(r#"<div class="columns item"><div class="item_title"><a href="/main/video?id=2">{code}1 Other</a>
            <a href="/main/video?id=1">{code} Sample</a></div></div>"#))
            .with_route("https://ggjav.com/main/video?id=1",200,
            format!(r#"<h2 class="title_text">{code} Sample A A</h2><div class="meta_block">
            <div class="video_number">{found}</div><div class="model_name">A</div></div><aside>{code}</aside>"#)),
        "javdb" => http.with_route(format!("https://javdb.com/search?q={code}"),200,
            format!(r#"<div class="toolbar"></div><div class="movie-list">
            <div class="item"><a class="box" href="/v/a" title="Other"><div class="video-title"><strong>{code}1</strong></div><div class="meta">2001-01-01</div></a></div>
            <div class="item"><a class="box" href="/v/b" title="Sample"><div class="video-title"><strong>{found}</strong></div>
            <div class="score"><span class="value">4.69分</span></div></a></div></div><aside>{code}</aside>"#)),
        _ => unreachable!()
    }
}

fn run(site: &str, input: &str, http: StaticHttp) -> Result<Value, String> {
    let (source, js) = script(site);
    Sandbox::new(RunLimits::default(), Arc::new(http))
        .run(source.manifest(), &js, &json!({"dvdId":input}))
        .map(|r| r.output)
        .map_err(|e| e.to_string())
}

#[test]
fn exact_ids_and_isolated_fields() {
    for site in SITES {
        for (input, query, output) in [
            ("HEYZO-1500", "HEYZO-1500", "HEYZO-1500"),
            ("heyzo1500", "HEYZO-1500", "HEYZO-1500"),
            ("HEYZO_1500", "HEYZO-1500", "HEYZO-1500"),
            ("HEYZO-0150", "HEYZO-0150", "HEYZO-0150"),
            ("HEYZO-150", "HEYZO-0150", "HEYZO-150"),
        ] {
            let r = run(site, input, pages(site, query, query)).unwrap();
            assert_eq!(r["dvdId"], output);
            assert_eq!(r["title"], "Sample");
            match site {
                "javmenu" => {
                    assert_eq!(r["durationMin"], 64);
                    assert_eq!(r["releaseDate"], "2017-05-28");
                    assert_eq!(r["actresses"], json!(["A"]));
                }
                "ggjav" => assert_eq!(r["actresses"], json!(["A"])),
                "javdb" => {
                    assert_eq!(r["rating"], 4.69);
                    assert!(r["releaseDate"].is_null());
                }
                _ => unreachable!(),
            }
        }
    }
}

#[test]
fn reject_wrong_ids_and_blocked_pages() {
    for (site, url) in SITES.into_iter().zip([
        "https://javmenu.com/zh/HEYZO-1500",
        "https://ggjav.com/main/search?string=heyzo-1500",
        "https://javdb.com/search?q=HEYZO-1500",
    ]) {
        for input in ["ABC-1500", "HEYZO-15000", "HEYZO-15", "HEYZO-1500A"] {
            assert!(run(site, input, StaticHttp::new())
                .unwrap_err()
                .contains("E_INVALID_ARGUMENT"));
        }
        for other in ["HEYZO-1501", "HEYZO-15000", "HEYZO-0150"] {
            assert!(run(site, "HEYZO-1500", pages(site, "HEYZO-1500", other))
                .unwrap_err()
                .contains("E_NOT_FOUND"));
        }
        for (body, expected) in [
            ("<title>Just a moment...</title>", "E_BLOCKED"),
            ("", "E_NOT_FOUND"),
            ("<aside>HEYZO-1500</aside>", "E_NOT_FOUND"),
        ] {
            let error = run(
                site,
                "HEYZO-1500",
                StaticHttp::new().with_route(url, 200, body),
            )
            .unwrap_err();
            assert!(error.contains(expected), "{site} {error}");
        }
    }
}

#[test]
#[ignore = "访问公开站点"]
fn live_sources_and_failover() {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(check_live());
}

async fn check_live() {
    let config = HttpConfig {
        proxy: std::env::var("HEYZO_TEST_PROXY").ok(),
        ..HttpConfig::default()
    };
    let ctx = SourceCtx::new(
        Arc::new(HttpClient::new(config).unwrap()),
        Default::default(),
    );
    let id = AvId::parse("HEYZO-1500").unwrap();
    let mut registry = Registry::new(vec![], vec![]);
    for site in SITES {
        let (src, _) = script(site);
        let raw = src.fetch(&ctx, &id).await.unwrap();
        println!("{site} {:?} fields={:?}", raw.dvd_id, raw.covered_fields());
        assert_eq!(raw.dvd_id.as_deref(), Some("HEYZO-1500"));
        assert!(raw.title.unwrap().contains("アフター6"));
        assert!(raw.assets.iter().any(|a| a.url.starts_with("https://")));
        if site != "javdb" {
            assert!(raw.actresses.iter().any(|a| a == "葵千恵"));
        }
        if site != "ggjav" {
            assert_eq!(raw.release_date.as_deref(), Some("2017-05-28"));
        }
        if site == "javmenu" {
            assert_eq!(raw.duration_min, Some(64));
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
        let other = src
            .fetch(&ctx, &AvId::parse("HEYZO-0150").unwrap())
            .await
            .unwrap();
        assert_eq!(other.dvd_id.as_deref(), Some("HEYZO-0150"));
        assert!(other.title.is_some());
        if site == "ggjav" {
            assert_eq!(other.actresses, ["愛海一夏"]);
        }
        if site == "javmenu" {
            assert_eq!(other.actresses, ["矢島由貴"]);
        }
        if site != "ggjav" {
            assert_eq!(other.release_date.as_deref(), Some("2012-10-19"));
        }
        println!(
            "{site} {:?} fields={:?}",
            other.dvd_id,
            other.covered_fields()
        );
        // 模拟首站被拦截，保留真实清单和其余来源的联网实现。
        let adapter = if site == "javmenu" {
            ScriptSource::new(src.manifest().clone(),r#"globalThis.fetchMovie = function(){ throw new Error("E_BLOCKED: simulated"); };"#,RunLimits::default()).unwrap()
        } else {
            src
        };
        registry
            .register_dynamic(adapter.descriptor().unwrap().clone(), Arc::new(adapter))
            .unwrap();
    }
    tokio::time::sleep(Duration::from_secs(2)).await;
    let options = FetchOptions {
        parallel_fill: true,
        ..Default::default()
    };
    let result = fetch_movie(
        &registry,
        &ctx,
        &HealthTracker::new(3, Duration::from_secs(60)),
        &id,
        &options,
        &MergePolicy::default_policy(),
        None,
    )
    .await;
    for attempt in &result.attempts {
        println!(
            "{} {:?} {:?}",
            attempt.source_id, attempt.result, attempt.reason
        );
    }
    let merged = result.merged.unwrap();
    assert_eq!(merged.dvd_id, "HEYZO-1500");
    assert_eq!(merged.release_date.as_deref(), Some("2017-05-28"));
    assert!(merged.rating.is_some());
    assert_eq!(result.candidates[0].source_id, "heyzo-ggjav");
    assert_eq!(result.candidates[1].source_id, "heyzo-javdb");
}
