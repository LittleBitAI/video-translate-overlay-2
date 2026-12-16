//! Read-only YouTube metadata with no API key: the public InnerTube requests a
//! YouTube page itself makes (`/youtubei/v1/player` and `/youtubei/v1/next`).
use crate::{
    api::{err, ApiError},
    http::{self, Request},
    Core,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Mutex;
use url::{Host, Url};

const BASE: &str = "https://www.youtube.com";
/// The phone client answers a player request without signing in or a
/// proof-of-origin token; the desktop web client sends this app's anonymous
/// requests to the page-reload bot check instead.
const ANDROID_CLIENT_VERSION: &str = "20.10.38";
const ANDROID_USER_AGENT: &str = "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip";
/// The web client's watch-next response names the channel and its disclosed
/// `subscriberCountText` in English (`hl=en`).
const WEB_CLIENT_VERSION: &str = "2.20261216.00.00";
const WEB_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const TIMEOUT_MS: i32 = 10_000;
const MIN_DURATION_SECONDS: u64 = 300;
const MIN_SUBSCRIBERS: u64 = 10_000;

fn unavailable() -> ApiError {
    err(
        503,
        "youtube_api_unavailable",
        "YouTube에서 영상 정보를 확인하지 못했습니다. 다시 시도해 주세요.",
    )
}

#[derive(Clone, serde::Serialize)]
pub(crate) struct Video {
    pub video_id: String,
    pub title: String,
    pub description: String,
    pub channel_id: String,
    pub channel: String,
    pub subscribers: u64,
    pub duration_seconds: u64,
}

struct Candidate {
    video_id: String,
    title: String,
    description: String,
    channel_id: String,
    channel: String,
    duration_seconds: u64,
}

pub(crate) struct Client {
    base: String,
    /// What each channel's watch-next response disclosed, kept across the
    /// candidates of one run so a channel is asked about once.
    channels: Mutex<BTreeMap<String, Option<u64>>>,
}

impl Client {
    pub(crate) fn new(core: &Core) -> Self {
        let endpoint = &core.cfg.gemini_base_url;
        let local = Url::parse(endpoint).is_ok_and(|u| match u.host() {
            Some(Host::Ipv4(ip)) => ip.is_loopback(),
            Some(Host::Ipv6(ip)) => ip.is_loopback(),
            _ => false,
        });
        let base = if core.cfg.allow_loopback_media && local {
            endpoint.trim_end_matches('/').to_string()
        } else {
            BASE.to_string()
        };
        Self::at(base)
    }

    fn at(base: String) -> Self {
        Self {
            base,
            channels: Mutex::new(BTreeMap::new()),
        }
    }

    fn post(
        &self,
        url: &str,
        body: &Value,
        headers: &[(&str, &str)],
        user_agent: &str,
    ) -> Result<Value, ApiError> {
        let body = body.to_string();
        let mut request = Request::post(url, body.as_bytes())
            .header("Content-Type", "application/json")
            .header("User-Agent", user_agent);
        for (name, value) in headers {
            request = request.header(name, value);
        }
        request.timeout_ms = TIMEOUT_MS;
        request.follow_redirects = false;
        let reply = http::send(request).map_err(|_| unavailable())?;
        if reply.status != 200 {
            return Err(unavailable());
        }
        let bytes = reply.bytes(4 << 20).map_err(|_| unavailable())?;
        serde_json::from_slice(&bytes).map_err(|_| unavailable())
    }

    fn player(&self, id: &str) -> Result<Value, ApiError> {
        let url = format!("{}/youtubei/v1/player?prettyPrint=false", self.base);
        let body = json!({
            "videoId": id,
            "context": {"client": {
                "clientName": "ANDROID",
                "clientVersion": ANDROID_CLIENT_VERSION,
                "androidSdkVersion": 34,
                "osName": "Android",
                "osVersion": "14",
                "hl": "en",
            }},
            "contentCheckOk": true,
            "racyCheckOk": true,
        });
        self.post(
            &url,
            &body,
            &[
                ("X-YouTube-Client-Name", "3"),
                ("X-YouTube-Client-Version", ANDROID_CLIENT_VERSION),
            ],
            ANDROID_USER_AGENT,
        )
    }

    fn next(&self, id: &str) -> Result<Value, ApiError> {
        let url = format!("{}/youtubei/v1/next?prettyPrint=false", self.base);
        let body = json!({
            "videoId": id,
            "context": {"client": {
                "clientName": "WEB",
                "clientVersion": WEB_CLIENT_VERSION,
                "hl": "en",
            }},
        });
        self.post(
            &url,
            &body,
            &[
                ("X-YouTube-Client-Name", "1"),
                ("X-YouTube-Client-Version", WEB_CLIENT_VERSION),
                ("Origin", "https://www.youtube.com"),
            ],
            WEB_USER_AGENT,
        )
    }

    pub(crate) fn verify(&self, ids: &BTreeSet<String>) -> Result<Vec<Video>, ApiError> {
        let mut verified = BTreeMap::new();
        for id in ids {
            let player = self.player(id)?;
            let Some(candidate) = candidate_of(id, &player) else {
                continue;
            };
            let Some(subscribers) = self.subscribers(&candidate.channel_id, id)? else {
                continue;
            };
            verified.insert(
                id.clone(),
                Video {
                    video_id: candidate.video_id,
                    title: candidate.title,
                    description: candidate.description,
                    channel_id: candidate.channel_id,
                    channel: candidate.channel,
                    subscribers,
                    duration_seconds: candidate.duration_seconds,
                },
            );
        }
        Ok(verified.into_values().collect())
    }

    /// The channel's disclosed subscriber count when it reaches the threshold.
    fn subscribers(&self, channel_id: &str, video_id: &str) -> Result<Option<u64>, ApiError> {
        if let Some(cached) = self.channels.lock().unwrap().get(channel_id).copied() {
            return Ok(cached);
        }
        let next = self.next(video_id)?;
        let count = subscribers_of(channel_id, &next).filter(|&n| n >= MIN_SUBSCRIBERS);
        self.channels
            .lock()
            .unwrap()
            .insert(channel_id.to_string(), count);
        Ok(count)
    }
}

/// One playable, public or unlisted, non-live video of five minutes or more
/// with a title; private, upcoming, short and missing videos give `None`.
fn candidate_of(id: &str, player: &Value) -> Option<Candidate> {
    if player["playabilityStatus"]["status"].as_str() != Some("OK") {
        return None;
    }
    let details = &player["videoDetails"];
    if details["isPrivate"] == true
        || details["isLive"] == true
        || details["isUpcoming"] == true
        || player["playabilityStatus"]["liveStreamability"].is_object()
        || player["microformat"]["playerMicroformatRenderer"]["liveBroadcastDetails"]["isLiveNow"]
            == true
    {
        return None;
    }
    let duration_seconds = match &details["lengthSeconds"] {
        Value::String(value) => value.parse::<u64>().ok()?,
        Value::Number(value) => value.as_u64()?,
        _ => return None,
    };
    if duration_seconds < MIN_DURATION_SECONDS {
        return None;
    }
    let title = details["title"].as_str().filter(|s| !s.trim().is_empty())?;
    let channel_id = details["channelId"].as_str().filter(|s| !s.is_empty())?;
    Some(Candidate {
        video_id: id.to_string(),
        title: title.to_string(),
        description: details["shortDescription"]
            .as_str()
            .unwrap_or("")
            .to_string(),
        channel_id: channel_id.to_string(),
        channel: details["author"].as_str().unwrap_or("").to_string(),
        duration_seconds,
    })
}

/// The channel's subscriber count in a watch-next response: only the owner
/// renderer of this channel, and only when YouTube discloses the count.
fn subscribers_of(channel_id: &str, next: &Value) -> Option<u64> {
    let mut owners = Vec::new();
    owner_renderers(next, &mut owners);
    let owner = owners
        .iter()
        .copied()
        .find(|owner| owner_channel(owner) == Some(channel_id))
        .or_else(|| match owners.as_slice() {
            [only] if owner_channel(only).is_none() => Some(*only),
            _ => None,
        })?;
    parse_subscribers(&text(&owner["subscriberCountText"])?)
}

fn owner_renderers<'a>(value: &'a Value, out: &mut Vec<&'a Value>) {
    match value {
        Value::Object(map) => {
            for (key, child) in map {
                if key == "videoOwnerRenderer" && child.is_object() {
                    out.push(child);
                }
                owner_renderers(child, out);
            }
        }
        Value::Array(items) => items.iter().for_each(|child| owner_renderers(child, out)),
        _ => {}
    }
}

fn owner_channel(owner: &Value) -> Option<&str> {
    owner["navigationEndpoint"]["browseEndpoint"]["browseId"]
        .as_str()
        .filter(|id| !id.is_empty())
}

/// The text of a YouTube text object (`simpleText`, `content`, `runs`, or the
/// accessibility label YouTube puts on the same text).
fn text(value: &Value) -> Option<String> {
    if let Some(s) = value.as_str() {
        return Some(s.to_string());
    }
    for key in ["simpleText", "content"] {
        if let Some(s) = value[key].as_str().filter(|s| !s.trim().is_empty()) {
            return Some(s.to_string());
        }
    }
    let runs: String = value["runs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|run| run["text"].as_str())
        .collect();
    if !runs.trim().is_empty() {
        return Some(runs);
    }
    let label = value["accessibility"]["accessibilityData"]["label"].as_str()?;
    (!label.trim().is_empty()).then(|| label.to_string())
}

/// A formatted subscriber count (`10K`, `75.2K`, `1.2M`, `10,000`,
/// `1.81 million`) as a number. `None` when no count is disclosed.
fn parse_subscribers(text: &str) -> Option<u64> {
    let trimmed = text.trim();
    let start = trimmed.find(|c: char| c.is_ascii_digit())?;
    let rest = &trimmed[start..];
    let end = rest
        .find(|c: char| !(c.is_ascii_digit() || c == ',' || c == '.'))
        .unwrap_or(rest.len());
    let cleaned: String = rest[..end].chars().filter(|&c| c != ',').collect();
    let value: f64 = cleaned.parse().ok()?;
    if !value.is_finite() || value < 0.0 {
        return None;
    }
    let suffix = rest[end..].trim_start().to_ascii_lowercase();
    let scale = if suffix.starts_with('k') || suffix.starts_with("thousand") {
        1_000.0
    } else if suffix.starts_with('m') || suffix.starts_with("million") {
        1_000_000.0
    } else if suffix.starts_with('b') || suffix.starts_with("billion") {
        1_000_000_000.0
    } else {
        1.0
    };
    Some((value * scale).round() as u64)
}

#[cfg(test)]
#[path = "youtube_data_live_tests.rs"]
mod live_tests;

#[cfg(test)]
mod tests {
    use super::*;

    fn details() -> Value {
        json!({
            "videoId": "abcDEF12345",
            "title": "Attention, explained",
            "lengthSeconds": "600",
            "channelId": "UCchannel",
            "author": "Open Lectures",
            "shortDescription": "A practical tutorial in attention",
            "isPrivate": false,
            "isLiveContent": false,
        })
    }

    fn player(details: Value) -> Value {
        json!({"playabilityStatus": {"status": "OK"}, "videoDetails": details})
    }

    fn candidate(details: Value) -> Option<Candidate> {
        candidate_of("abcDEF12345", &player(details))
    }

    #[test]
    fn only_public_recorded_five_minute_videos_with_titles_pass_the_player_filters() {
        let ok = candidate(details()).expect("a public ten-minute lecture");
        assert_eq!(ok.title, "Attention, explained");
        assert_eq!(ok.description, "A practical tutorial in attention");
        assert_eq!(ok.channel_id, "UCchannel");
        assert_eq!(ok.channel, "Open Lectures");
        assert_eq!(ok.duration_seconds, 600);
        assert!(candidate(json!({})).is_none());

        let mut d = details();
        d["lengthSeconds"] = json!("300");
        assert_eq!(candidate(d).unwrap().duration_seconds, 300);
        for (key, value) in [
            ("lengthSeconds", json!("299")),
            ("title", json!("")),
            ("title", json!("   ")),
            ("isPrivate", json!(true)),
            ("isLive", json!(true)),
            ("isUpcoming", json!(true)),
        ] {
            let mut d = details();
            d[key] = value.clone();
            assert!(candidate(d).is_none(), "{key}={value}");
        }
        let mut d = details();
        d["channelId"] = json!("");
        assert!(candidate(d).is_none());
        let mut d = details();
        d.as_object_mut().unwrap().remove("shortDescription");
        assert_eq!(candidate(d).unwrap().description, "");

        for player in [
            json!({"playabilityStatus": {"status": "UNPLAYABLE"}, "videoDetails": details()}),
            json!({"playabilityStatus": {"status": "LOGIN_REQUIRED"}, "videoDetails": details()}),
            json!({"playabilityStatus": {"status": "ERROR"}}),
            {
                let mut p = player(details());
                p["playabilityStatus"]["liveStreamability"] = json!({"liveStreamabilityRenderer": {}});
                p
            },
            {
                let mut p = player(details());
                p["microformat"] = json!({"playerMicroformatRenderer": {"liveBroadcastDetails": {"isLiveNow": true}}});
                p
            },
        ] {
            assert!(candidate_of("abcDEF12345", &player).is_none());
        }
    }

    #[test]
    fn formatted_counts_parse_as_numbers() {
        for (shown, expected) in [
            ("10K subscribers", Some(10_000)),
            ("75.2K subscribers", Some(75_200)),
            ("1.2M subscribers", Some(1_200_000)),
            ("10,000 subscribers", Some(10_000)),
            ("1.81 million subscribers", Some(1_810_000)),
            ("1.2B subscribers", Some(1_200_000_000)),
            ("999 subscribers", Some(999)),
            ("No subscribers", None),
            ("", None),
        ] {
            assert_eq!(parse_subscribers(shown), expected, "{shown}");
        }
    }

    #[test]
    fn subscribers_come_only_from_the_matching_owner_and_only_when_disclosed() {
        let response = |owner: Value| {
            json!({"contents": {"twoColumnWatchNextResults": {"results": {"results": {"contents": [
                {"videoPrimaryInfoRenderer": {"title": {"runs": [{"text": "Lecture"}]}}},
                {"videoSecondaryInfoRenderer": {"owner": {"videoOwnerRenderer": owner}}},
            ]}}}}})
        };
        let owner = json!({
            "title": {"runs": [{"text": "Open Lectures"}]},
            "navigationEndpoint": {"browseEndpoint": {"browseId": "UCchannel"}},
            "subscriberCountText": {"simpleText": "75.2K subscribers"},
        });
        let next = response(owner.clone());
        assert_eq!(subscribers_of("UCchannel", &next), Some(75_200));
        assert_eq!(subscribers_of("UCother", &next), None);

        let mut hidden = owner.clone();
        hidden.as_object_mut().unwrap().remove("subscriberCountText");
        assert_eq!(subscribers_of("UCchannel", &response(hidden)), None);

        let mut label_only = owner;
        label_only["subscriberCountText"] = json!({
            "accessibility": {"accessibilityData": {"label": "1.81 million subscribers"}},
        });
        assert_eq!(subscribers_of("UCchannel", &response(label_only)), Some(1_810_000));
        assert_eq!(subscribers_of("UCchannel", &json!({})), None);
    }
}
