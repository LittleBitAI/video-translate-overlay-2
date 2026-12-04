use super::*;

#[cfg(feature = "tools")]
#[test]
fn discovery_trace_records_shape_without_provider_text_or_links() {
    let reply = json!({
        "candidates": [{
            "finishReason": "untrusted value",
            "groundingMetadata": {"webSearchQueries":["private query"]},
        }],
        "usageMetadata": {"toolUsePromptTokenCount": 9},
    });
    let text = "https://youtu.be/bareTest001";
    assert_eq!(
        discovery_shape(&reply, text),
        json!({
            "candidates":1, "finishReason":"other", "text_chars":text.len(),
            "youtube_links":1, "redirect_links":0, "groundingMetadata":true,
            "webSearchQueries":1, "groundingChunks":null, "groundingSupports":null,
            "searchEntryPoint":false, "citationSources":null, "toolUsePromptTokenCount":9,
        })
    );
}

#[test]
fn discovery_collects_bare_ids_and_resolved_citations_and_checks_the_named_source() {
    let redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/fixture";
    let cited = "https://university.example/speaker";
    let metadata = json!({"groundingMetadata":{"groundingChunks":[
        {"web":{"uri":redirect}},{"web":{"uri":cited}}
    ]}});
    let text = json!({"videos":[
        {"video_id":"bareTest001","credential_note":"컴퓨터과학 교수입니다.", "credential_source":cited},
        {"video_id":"bareTest002","credential_note":"컴퓨터과학 교수입니다.", "credential_source":"https://university.example/other"},
    ],"other":"See https://youtu.be/directId001?t=7 for another lecture"}).to_string();
    let found = discover(&text, &metadata, false, |link| {
        if google_redirect(&link) {
            Url::parse("https://www.youtube.com/watch?v=fromCite001").ok()
        } else {
            Some(link)
        }
    })
    .unwrap();
    assert!(["bareTest001", "bareTest002", "directId001", "fromCite001"]
        .iter()
        .all(|id| found.ids.contains(*id)));
    assert_eq!(found.credentials.len(), 1);
    assert_eq!(found.credentials["bareTest001"].url, cited);
    assert!(found.grounded);
}

#[test]
fn discovery_verifies_ids_without_grounding_and_records_grounding_as_a_diagnostic() {
    let candidate = json!({});
    let url = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/fixture";
    let text = format!("See [lecture]({url}) and bareTest001");
    let target = Url::parse("https://youtu.be/fromCite001").unwrap();
    let discovery = discover(&text, &candidate, false, |link| {
        assert_eq!(link.as_str(), url);
        Some(target.clone())
    })
    .unwrap();
    assert!(discovery.ids.contains("bareTest001"));
    assert!(discovery.ids.contains("fromCite001"));
    assert!(discovery.credentials.is_empty());
    assert!(discovery.grounded);

    let unresolved = discover(url, &candidate, false, |_| None).unwrap();
    assert!(unresolved.ids.is_empty());
    assert!(!unresolved.grounded);
    let generic = "https://www.google.com/url?q=https%3A%2F%2Fyoutu.be%2FfromCite001";
    let generic = discover(generic, &candidate, false, |_| Some(target.clone())).unwrap();
    assert!(generic.ids.contains("fromCite001"));
    assert!(!generic.grounded);
    let plain = discover(
        "https://www.youtube.com/watch?v=fromCite001",
        &candidate,
        false,
        Some,
    )
    .unwrap();
    assert_eq!(plain.ids, BTreeSet::from(["fromCite001".into()]));
    assert!(!plain.grounded);
    assert!(discover("No videos found.", &candidate, false, Some)
        .unwrap()
        .ids
        .is_empty());
    assert!(discover("", &candidate, false, Some).is_err());
    assert!(discover(" \n\t", &candidate, false, Some).is_err());
    assert!(discover("No videos found.", &candidate, true, Some)
        .unwrap()
        .grounded);
}

#[test]
fn shortlist_orders_by_grade_and_caps_each_channel_before_the_total() {
    let videos: Vec<_> = (0..13)
        .map(|i| Video {
            video_id: format!("candidate{i:02}"),
            title: "Quote".into(),
            description: "".into(),
            channel: "name".into(),
            channel_id: if i < 3 {
                "one".into()
            } else {
                format!("channel{i}")
            },
            subscribers: 10_000,
            duration_seconds: 300,
        })
        .collect();
    let reply = json!({"results":videos.iter().enumerate().map(|(i,v)| json!({
        "video_id":v.video_id,"reason":"강의에 이어집니다.","grade":if i == 0 { "B" } else { "A" },
        "builds_on":"source","evidence_quote":"Quote",
    })).collect::<Vec<_>>()});
    let cards = checked_cards(
        &reply,
        &[json!({"video_key":"source","title":"Source"})],
        &videos,
        &BTreeMap::new(),
    );
    let cards = shortlist(cards, &BTreeSet::new());
    assert_eq!(cards.len(), 10);
    assert_eq!(
        cards
            .iter()
            .filter(|card| card.channel_id == "one")
            .map(|card| card.video_id.as_str())
            .collect::<Vec<_>>(),
        ["candidate01", "candidate02"]
    );
    assert!(cards.iter().all(|card| card.grade == "A"));
}
