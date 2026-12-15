//! Android site replies. Trusted study actions arrive through Tauri on main.
use crate::api::ApiResult;
use serde_json::{json, Value};

/// The page's one-line reply, carrying the request id back to its promise.
pub fn message(id: &Value, result: ApiResult) -> String {
    match result {
        Ok(body) => json!({ "id": id, "ok": true, "body": body }).to_string(),
        Err(error) => json!({ "id": id, "ok": false, "error": error }).to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api;

    #[test]
    fn a_reply_carries_its_request_id_and_the_api_error_body() {
        let ok = message(&json!(7), Ok(json!({"conversations": []})));
        assert_eq!(serde_json::from_str::<Value>(&ok).unwrap(), json!({"id": 7, "ok": true, "body": {"conversations": []}}));
        let refused = message(&json!(9), Err(api::err(428, "no_key", "키가 없습니다.")));
        let refused: Value = serde_json::from_str(&refused).unwrap();
        assert_eq!(refused["id"], 9);
        assert_eq!(refused["ok"], false);
        assert_eq!(refused["error"]["status"], 428);
        assert_eq!(refused["error"]["error"], "no_key");
    }
}
