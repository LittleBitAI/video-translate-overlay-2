use super::*;

#[test]
fn diagnostics_scrub_keys_and_header_values_before_either_sink() {
    let key = "AIzaSy-test-key-0123456789";
    for message in [format!("refused {key}"), "X-Goog-Api-Key: arbitrary-secret\nnext".into(),
        "{\"x-goog-api-key\":\"another-secret\"}".into(), "x-goog-api-key='last-secret'".into(),
        r#"{\"x-goog-api-key\":\"escaped-secret\"}"#.into()] {
        let clean = redact(&message);
        for secret in [key, "arbitrary-secret", "another-secret", "last-secret", "escaped-secret"] { assert!(!clean.contains(secret)); }
        assert!(clean.contains("[redacted]"));
    }
    assert_eq!(redact("한글 HTTP 403 reason=SERVICE_DISABLED"), "한글 HTTP 403 reason=SERVICE_DISABLED");
}

#[test]
fn diagnostics_scrub_aq_keys_and_any_key_query_value() {
    let aq = "AQ.Ab8RN6Lio6fXQ9Vn-7bC2dE4fG6hJ8kL0mN2pQ";
    assert!(aq.len() >= 14);
    for message in [
        format!("refused {aq} by provider"),
        format!("https://aiplatform.googleapis.com/v1/publishers/google/models/m:generateContent?key={aq}&alt=sse"),
        format!("{{\"error\":{{\"message\":\"API key {aq} is not valid\"}}}}"),
    ] {
        let clean = redact(&message);
        assert!(!clean.contains("Ab8RN6"), "{clean}");
        assert!(clean.contains("[redacted]"), "{clean}");
    }
    // The query parameter value is scrubbed even when it is not an AQ. token,
    // and the rest of the query string survives.
    let clean = redact("https://example.test/v1beta/models/m:generateContent?key=some-other-secret&alt=sse");
    assert!(!clean.contains("some-other-secret"), "{clean}");
    assert!(clean.contains("key=[redacted]"), "{clean}");
    assert!(clean.contains("alt=sse"), "{clean}");
    // Too short to be an AQ. key: left alone, like a short AIza prefix.
    assert_eq!(redact("AQ.short and AQ. tokens"), "AQ.short and AQ. tokens");
    assert_eq!(redact("AIza short"), "AIza short");
    assert_eq!(redact("한글 key=값"), "한글 key=값");
}

#[test]
fn diagnostics_rotate_at_512_kib_and_keep_one_backup() {
    let dir = std::env::temp_dir().join(format!("vto-diagnostics-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("diagnostics.log");
    std::fs::write(&path, vec![b'x'; DIAGNOSTIC_LIMIT as usize]).unwrap();
    append_diagnostic(&path, "[timestamp] [vto] first\n").unwrap();
    assert_eq!(std::fs::metadata(path.with_extension("log.1")).unwrap().len(), DIAGNOSTIC_LIMIT);
    std::fs::write(&path, vec![b'y'; DIAGNOSTIC_LIMIT as usize]).unwrap();
    append_diagnostic(&path, "[timestamp] [vto] second\n").unwrap();
    assert!(std::fs::read(path.with_extension("log.1")).unwrap().iter().all(|b| *b == b'y'));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "[timestamp] [vto] second\n");
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2);
    std::fs::remove_dir_all(dir).unwrap();
}
