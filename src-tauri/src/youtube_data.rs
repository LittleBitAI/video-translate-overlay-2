//! Read-only YouTube metadata. Keys travel only in the fixed API request header.
use crate::{
    api::{err, ApiError, ApiResult},
    http::{self, Request},
    Core,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use url::{Host, Url};

const BASE: &str = "https://www.googleapis.com";

pub(crate) fn credential_error() -> ApiError {
    err(
        500,
        "credential_store",
        "이 기기에서 YouTube Data API 키를 읽거나 저장하지 못했습니다.",
    )
}

pub(crate) fn key(core: &Core) -> Result<Option<String>, ApiError> {
    core.svc
        .keystore
        .youtube()
        .map(|store| store.get())
        .transpose()
        .map(|key| key.flatten())
        .map_err(|_| credential_error())
}

pub(crate) fn settings(core: &Core, key: Option<&str>) -> ApiResult {
    let store = core.svc.keystore.youtube().ok_or_else(credential_error)?;
    let Some(key) = key else {
        store.delete().map_err(|_| credential_error())?;
        if store.get().map_err(|_| credential_error())?.is_some() {
            return Err(credential_error());
        }
        return Ok(json!({"youtube_key_set":false}));
    };
    let key = key.trim();
    if !(20..=200).contains(&key.len())
        || !key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err(err(400, "bad_key", "YouTube Data API 키 모양이 아닙니다."));
    }
    Client::new(core, key).list("videos", "id", &["dQw4w9WgXcQ"])?;
    store.set(key).map_err(|_| credential_error())?;
    Ok(json!({"youtube_key_set":true,"youtube_key_masked":format!("••••{}", &key[key.len()-4..])}))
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

pub(crate) struct Client<'a> {
    base: &'a str,
    key: &'a str,
}

impl<'a> Client<'a> {
    pub(crate) fn new(core: &'a Core, key: &'a str) -> Self {
        let endpoint = &core.cfg.gemini_base_url;
        let local = Url::parse(endpoint).is_ok_and(|u| match u.host() {
            Some(Host::Ipv4(ip)) => ip.is_loopback(),
            Some(Host::Ipv6(ip)) => ip.is_loopback(),
            _ => false,
        });
        let base = if core.cfg.allow_loopback_media && local {
            endpoint
        } else {
            BASE
        };
        Self { base, key }
    }

    fn list(&self, resource: &str, parts: &str, ids: &[&str]) -> Result<Vec<Value>, ApiError> {
        let unavailable = || {
            err(
                503,
                "youtube_api_unavailable",
                "YouTube에서 영상 정보를 확인하지 못했습니다. 다시 시도해 주세요.",
            )
        };
        let mut url = Url::parse(&format!(
            "{}/youtube/v3/{resource}",
            self.base.trim_end_matches('/')
        ))
        .map_err(|_| unavailable())?;
        url.query_pairs_mut()
            .append_pair("part", parts)
            .append_pair("id", &ids.join(","));
        let mut request = Request::get(url.as_str()).header("x-goog-api-key", self.key);
        request.follow_redirects = false;
        let reply = http::send(request).map_err(|_| unavailable())?;
        let status = reply.status;
        let bytes = reply.bytes(4 << 20).map_err(|_| unavailable())?;
        let body: Value = serde_json::from_slice(&bytes).map_err(|_| unavailable())?;
        if matches!(status, 400 | 401 | 403) {
            let quota = body["error"]["errors"].as_array().is_some_and(|errors| {
                errors.iter().any(|e| {
                    matches!(
                        e["reason"].as_str(),
                        Some(
                            "quotaExceeded"
                                | "dailyLimitExceeded"
                                | "rateLimitExceeded"
                                | "userRateLimitExceeded"
                        )
                    )
                })
            });
            if !quota {
                return Err(err(401, "youtube_key_rejected", "YouTube에서 키를 받아 주지 않았습니다. 설정에서 키와 YouTube Data API 사용 설정을 확인하세요."));
            }
        }
        if status != 200 {
            return Err(unavailable());
        }
        body.get("items")
            .and_then(Value::as_array)
            .cloned()
            .ok_or_else(unavailable)
    }

    pub(crate) fn verify(&self, ids: &BTreeSet<String>) -> Result<Vec<Video>, ApiError> {
        let ids: Vec<_> = ids.iter().map(String::as_str).collect();
        let mut videos = Vec::new();
        let mut channels = BTreeSet::new();
        for batch in ids.chunks(50) {
            for item in self.list("videos", "snippet,contentDetails,status", batch)? {
                if !item["id"].as_str().is_some_and(|id| batch.contains(&id)) {
                    continue;
                }
                if let Some(channel) = item["snippet"]["channelId"]
                    .as_str()
                    .filter(|id| !id.is_empty())
                {
                    channels.insert(channel.to_string());
                }
                videos.push(item);
            }
        }
        let channels: Vec<_> = channels.iter().map(String::as_str).collect();
        let mut counts = BTreeMap::new();
        for batch in channels.chunks(50) {
            for item in self.list("channels", "statistics", batch)? {
                let Some(id) = item["id"].as_str().filter(|id| batch.contains(id)) else {
                    continue;
                };
                let stats = &item["statistics"];
                if stats["hiddenSubscriberCount"] == false {
                    if let Some(count) = stats["subscriberCount"]
                        .as_str()
                        .and_then(|value| value.parse::<u64>().ok())
                        .filter(|&n| n >= 10_000)
                    {
                        counts.insert(id.to_string(), count);
                    }
                }
            }
        }
        let mut verified = BTreeMap::new();
        for video in videos {
            let snippet = &video["snippet"];
            if !matches!(
                video["status"]["privacyStatus"].as_str(),
                Some("public" | "unlisted")
            ) || snippet["liveBroadcastContent"] != "none"
            {
                continue;
            }
            let Some(duration_seconds) = video["contentDetails"]["duration"]
                .as_str()
                .and_then(duration)
                .filter(|&n| n >= 300)
            else {
                continue;
            };
            let Some(channel_id) = snippet["channelId"].as_str() else {
                continue;
            };
            let Some(&subscribers) = counts.get(channel_id) else {
                continue;
            };
            let Some(video_id) = video["id"].as_str() else {
                continue;
            };
            let Some(title) = snippet["title"].as_str().filter(|s| !s.trim().is_empty()) else {
                continue;
            };
            let Some(channel) = snippet["channelTitle"].as_str() else {
                continue;
            };
            verified.insert(
                video_id.to_string(),
                Video {
                    video_id: video_id.into(),
                    title: title.into(),
                    description: snippet["description"].as_str().unwrap_or("").into(),
                    channel_id: channel_id.into(),
                    channel: channel.into(),
                    subscribers,
                    duration_seconds,
                },
            );
        }
        Ok(verified.into_values().collect())
    }
}

// YouTube returns integer ISO 8601 days, hours, minutes and seconds.
fn duration(value: &str) -> Option<u64> {
    let mut rest = value.strip_prefix('P')?;
    let mut seconds = 0u64;
    if let Some((days, tail)) = rest.split_once('D') {
        seconds = days.parse::<u64>().ok()?.checked_mul(86400)?;
        rest = tail;
    }
    if rest.is_empty() {
        return Some(seconds);
    }
    rest = rest.strip_prefix('T')?;
    for (unit, weight) in [('H', 3600), ('M', 60), ('S', 1)] {
        if let Some((amount, tail)) = rest.split_once(unit) {
            seconds = seconds.checked_add(amount.parse::<u64>().ok()?.checked_mul(weight)?)?;
            rest = tail;
        }
    }
    rest.is_empty().then_some(seconds)
}
