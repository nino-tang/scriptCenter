//! Copy to mediaStudio's crates/scripts/tests as r052_tokyo_hot.rs before running
//! `cargo test -p media-scripts --test r052_tokyo_hot`. Add `-- --ignored --nocapture`
//! to verify MA0336 against the live site.

use std::{path::PathBuf, sync::Arc};

use media_scrape::{
    AssetKind, AvId, HttpClient, HttpConfig, RawMovie, Source, SourceCtx, SourceError,
};
use media_scripts::{
    map_source_error, movie_from_output, parse_manifest, source_error_from_script, HostHttp,
    HostHttpError, HttpRequest, HttpResponse, RunLimits, ScriptSource, StaticHttp,
};

const SCRIPT: &str = include_str!("../../../scriptCenter/scripts/tokyo-hot.user.js");
const DETAIL_URL: &str = "https://my.tokyo-hot.com/product/ma0336/?lang=ja";
const CATALOG_COVER: &str =
    "https://my.cdn.tokyo-hot.com/media/ma0336/list_image/20180624205243/410x231_default.jpg";
const SEARCH_URL: &str = "https://my.tokyo-hot.com/product/?q=ma0336&x=0&y=0&lang=ja";
const CANDIDATE_URL: &str = "https://my.tokyo-hot.com/product/sample-336/";
const SEARCH: &str = r#"<main id="main">
    <ul><li>ナビゲーション</li></ul>
    <ul>
        <li><a href="/product/n0336/">別作品</a> (作品番号: n0336)</li>
        <li><a href="https://other.example/product/sample-336/">他サイト</a>
            <a href="/product/sample-336/">サンプル</a> (作品番号: ma0336)</li>
    </ul>
</main>"#;

fn source() -> ScriptSource {
    let path = PathBuf::from("../../scriptCenter/scripts/tokyo-hot.user.js");
    let manifest = parse_manifest(SCRIPT, "tokyo-hot", path).unwrap();
    assert!(manifest.declares_scraper_protocol());
    assert!(manifest.is_auto_eligible());
    assert_eq!(manifest.supports, ["standard", "tokyo_hot"]);
    ScriptSource::new(manifest, SCRIPT, RunLimits::default()).unwrap()
}

fn detail(code: &str) -> String {
    format!(
        r#"<main id="main">
        <div class="contents"><h2>サンプル診療所</h2></div>
        <div class="sentence">サンプル紹介</div>
        <div class="infowrapper"><dl>
            <dt>出演者</dt><dd><a href="/cast/th1011167/">長澤りか</a></dd>
            <dt>プレイ内容</dt><dd><a>3P～複数プレイ</a><a>フェラ</a></dd>
            <dt>タグ</dt><dd><a>中出し</a><a>フェラ</a></dd>
            <dt>レーベル</dt><dd><a>ウラビマ太郎</a></dd>
            <dt>配信開始日</dt><dd>2018/09/10</dd>
            <dt>収録時間</dt><dd>01:07:15</dd>
            <dt>作品番号</dt><dd>{code}</dd>
        </dl></div>
        <ul><li class="package"><a href="https://tokyo-hot.com.other.example/jacket.jpg"></a>
            <a href="//img.tokyo-hot.com/sampleL.jpg"></a></li></ul>
        <a rel="cap" href="/images/still.jpg"></a>
        <a rel="cap" href="/images/still.jpg"></a>
        <a rel="cap" href="//other.example/still.jpg"></a>
    </main>"#
    )
}

async fn replay(input: &str, pages: impl HostHttp + 'static) -> Result<RawMovie, SourceError> {
    let id = AvId::parse(input).unwrap();
    let source = source();
    let outcome = source
        .run_once(Arc::new(pages), &id, &serde_json::json!({}))
        .await
        .map_err(source_error_from_script)?;
    movie_from_output(source.id(), &id, &outcome.output, &outcome.assets)
}

struct MissingDetail(StaticHttp);

impl HostHttp for MissingDetail {
    fn get(&self, request: &HttpRequest) -> Result<HttpResponse, HostHttpError> {
        if request.url == DETAIL_URL {
            return Err(map_source_error(SourceError::NotFound {
                message: "HTTP 404".into(),
            }));
        }
        self.0.get(request)
    }
}

#[tokio::test]
async fn exact_ma_detail_and_assets() {
    for input in ["ma0336", "MA-0336"] {
        let movie = replay(
            input,
            StaticHttp::new().with_route(DETAIL_URL, 200, detail("ma0336")),
        )
        .await
        .unwrap();
        assert_eq!(movie.dvd_id.as_deref(), Some("MA-0336"));
        assert_eq!(movie.cid.as_deref(), Some("ma0336"));
        assert_eq!(movie.title_ja.as_deref(), Some("サンプル診療所"));
        assert_eq!(movie.plot.as_deref(), Some("サンプル紹介"));
        assert_eq!(movie.actresses, ["長澤りか"]);
        assert_eq!(movie.label.as_deref(), Some("ウラビマ太郎"));
        assert_eq!(movie.release_date.as_deref(), Some("2018-09-10"));
        assert_eq!(movie.duration_min, Some(67));
        assert_eq!(movie.genres, ["3P～複数プレイ", "フェラ", "中出し"]);
        assert_eq!(movie.assets.len(), 2);
        assert_eq!(movie.assets[0].url, "https://img.tokyo-hot.com/sampleL.jpg");
        assert_eq!(
            movie.assets[1].url,
            "https://my.tokyo-hot.com/images/still.jpg"
        );
        assert_eq!(movie.assets[1].referer.as_deref(), Some(DETAIL_URL));
    }
}

#[tokio::test]
async fn search_accepts_a_different_product_path_after_detail_verification() {
    let results = || {
        StaticHttp::new()
            .with_route(DETAIL_URL, 200, detail("n0336"))
            .with_route(SEARCH_URL, 200, SEARCH)
    };
    let pages = results().with_route(CANDIDATE_URL, 200, detail("ma0336"));
    let movie = replay("ma0336", pages).await.unwrap();
    assert_eq!(movie.actresses, ["長澤りか"]);
    assert_eq!(movie.assets[0].referer.as_deref(), Some(CANDIDATE_URL));
    let pages = results().with_route(CANDIDATE_URL, 200, detail("ma03360"));
    assert!(matches!(
        replay("ma0336", pages).await,
        Err(SourceError::NotFound { .. })
    ));
}

#[tokio::test]
async fn search_recovers_from_the_live_host_mapping_for_404() {
    let pages = StaticHttp::new()
        .with_route(SEARCH_URL, 200, SEARCH)
        .with_route(CANDIDATE_URL, 200, detail("ma0336"));
    let movie = replay("ma0336", MissingDetail(pages)).await.unwrap();
    assert_eq!(movie.assets[0].referer.as_deref(), Some(CANDIDATE_URL));
}

#[tokio::test]
async fn misses_and_network_failures_have_distinct_errors() {
    for code in ["ma03360", "n0336", ""] {
        let pages = StaticHttp::new()
            .with_route(DETAIL_URL, 200, detail(code))
            .with_route(SEARCH_URL, 200, "<main id='main'><ul></ul></main>");
        assert!(matches!(
            replay("ma0336", pages).await,
            Err(SourceError::NotFound { .. })
        ));
    }
    let server_error = StaticHttp::new().with_route(DETAIL_URL, 503, "unavailable");
    assert!(matches!(
        replay("ma0336", server_error).await,
        Err(SourceError::Network { .. })
    ));
    let denied = StaticHttp::new().with_route(DETAIL_URL, 403, "forbidden");
    assert!(matches!(
        replay("ma0336", denied).await,
        Err(SourceError::Blocked { .. })
    ));
    assert!(matches!(
        replay("SSIS-001", StaticHttp::new()).await,
        Err(SourceError::NotFound { .. })
    ));
}

#[tokio::test]
async fn n_series_uses_its_own_number_and_has_a_thumbnail_fallback() {
    let page = detail("n1234")
        .replace(
            "class=\"infowrapper\"><dl>",
            "class=\"details\"><dl class=\"info\">",
        )
        .replace(
            "//img.tokyo-hot.com/sampleL.jpg",
            "//img.tokyo-hot.com/samplev.jpg",
        );
    let pages =
        StaticHttp::new().with_route("https://my.tokyo-hot.com/product/n1234/?lang=ja", 200, page);
    let movie = replay("n1234", pages).await.unwrap();
    assert_eq!(movie.dvd_id.as_deref(), Some("N1234"));
    assert_eq!(movie.assets[0].url, "https://img.tokyo-hot.com/samplev.jpg");
}

#[tokio::test]
async fn modern_detail_uses_only_the_matching_catalog_image_as_poster() {
    let page = detail("ma0336")
        .replace("https://tokyo-hot.com.other.example/jacket.jpg", "/images/still.jpg?v=2")
        .replace("//img.tokyo-hot.com/sampleL.jpg", "/media/ma0336/scap/stillL.jpg")
        .replace("</main>", &format!(r#"</main>
            <video poster="/images/player.jpg"></video>
            <div data-sample-player data-content-id="n0336" data-poster="/media/n0336/list_image/cover.jpg"></div>
            <div data-sample-player data-content-id="ma0336" data-poster="/media/n0336/list_image/cover.jpg"></div>
            <div data-sample-player data-content-id="ma0336" data-poster="{CATALOG_COVER}"></div>"#));
    let pages = StaticHttp::new().with_route(DETAIL_URL, 200, &page);
    let movie = replay("ma0336", pages).await.unwrap();
    assert_eq!(movie.assets.len(), 2);
    assert_eq!(movie.assets[0].kind, AssetKind::Poster);
    assert_eq!(movie.assets[0].url, CATALOG_COVER);
    assert_eq!(movie.assets[1].kind, AssetKind::Still);

    let page = page.replace(CATALOG_COVER, "/media/ma0336/scap/preview.jpg");
    let pages = StaticHttp::new().with_route(DETAIL_URL, 200, page);
    let movie = replay("ma0336", pages).await.unwrap();
    assert_eq!(movie.assets.len(), 1);
    assert_eq!(movie.assets[0].kind, AssetKind::Still);
}

#[tokio::test]
#[ignore = "访问 Tokyo Hot 官网"]
async fn live_ma0336() {
    let ctx = SourceCtx::new(
        Arc::new(HttpClient::new(HttpConfig::default()).unwrap()),
        Default::default(),
    );
    let id = AvId::parse("ma0336").unwrap();
    let movie = source().fetch(&ctx, &id).await.expect("官网详情须可访问");
    assert_eq!(movie.dvd_id.as_deref(), Some("MA-0336"));
    assert_eq!(movie.actresses, ["長澤りか"]);
    assert_eq!(movie.label.as_deref(), Some("ウラビマ太郎"));
    assert_eq!(movie.release_date.as_deref(), Some("2018-09-10"));
    assert_eq!(movie.duration_min, Some(67));
    assert!(movie.title.is_some());
    let posters: Vec<_> = movie
        .assets
        .iter()
        .filter(|asset| asset.kind == AssetKind::Poster)
        .collect();
    assert_eq!(posters.len(), 1);
    assert_eq!(posters[0].url, CATALOG_COVER);
    let stills: Vec<_> = movie
        .assets
        .iter()
        .filter(|asset| asset.kind == AssetKind::Still)
        .collect();
    assert_eq!(stills.len(), 5);
    assert!(stills
        .iter()
        .all(|asset| asset.url.contains("/media/ma0336/scap/")));
    println!(
        "MA-0336 matched with the official catalog image and {} gallery stills",
        stills.len()
    );
}
