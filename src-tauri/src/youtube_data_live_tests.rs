//! The opt-in live check of unauthenticated InnerTube verification: a real
//! public lecture passes the player and watch-next filters with YouTube's own
//! title, description, channel and disclosed subscriber count.

use super::*;

#[test]
#[ignore = "live YouTube request: needs network access to www.youtube.com"]
fn live_innertube_verifies_a_public_lecture() {
    // "Let's build GPT: from scratch, in code, spelled out." (Andrej Karpathy)
    let id = "kCc8FmEb1nY";
    let client = Client::at(BASE.to_string());
    let videos = client
        .verify(&BTreeSet::from([id.to_string()]))
        .expect("the unauthenticated InnerTube requests answer");
    assert_eq!(videos.len(), 1, "the lecture passed every filter");
    let video = &videos[0];
    assert_eq!(video.video_id, id);
    assert!(video.duration_seconds >= MIN_DURATION_SECONDS);
    assert!(video.subscribers >= MIN_SUBSCRIBERS);
    assert!(!video.title.trim().is_empty());
    assert!(!video.description.trim().is_empty());
    assert!(!video.channel.trim().is_empty());
    assert!(!video.channel_id.is_empty());
    println!(
        "LIVE innertube video_id={} title_chars={} channel={} channel_id={} subscribers={} duration_seconds={} description_chars={}",
        video.video_id,
        video.title.chars().count(),
        video.channel,
        video.channel_id,
        video.subscribers,
        video.duration_seconds,
        video.description.chars().count(),
    );
}
