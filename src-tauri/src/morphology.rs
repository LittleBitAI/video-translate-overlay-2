//! The picker and P23 both remove only the attached suffix of the last word.
use crate::api::{err, ApiError, ApiResult};
use lindera::{dictionary::load_dictionary, mode::Mode, segmenter::Segmenter};
use serde::Serialize;
use serde_json::json;
use std::sync::OnceLock;

static TOKENIZER: OnceLock<lindera::LinderaResult<Segmenter>> = OnceLock::new();

#[derive(Debug, Serialize)]
pub(crate) struct Term<'a> {
    pub text: &'a str,
    pub start_utf16: i64,
    pub end_utf16: i64,
}

fn term(text: &str, start_utf16: i64) -> Term<'_> {
    Term {
        text,
        start_utf16,
        end_utf16: start_utf16 + text.encode_utf16().count() as i64,
    }
}

fn trailing(c: char) -> bool {
    // Only sentence and clause marks. Unicode punctuation also includes delimiters, % and #.
    c.is_whitespace() || ".,;:!?…。，、；：！？．".contains(c)
}

fn trim_suffix(raw: &str) -> Result<&str, ApiError> {
    let text = raw.trim_end_matches(trailing);
    let Some(word) = text.split_whitespace().next_back() else {
        return Ok(text);
    };
    let unavailable = || err(500, "tokenization_failed", "자막 낱말을 분석하지 못했습니다.");
    let tokenizer = TOKENIZER
        .get_or_init(|| load_dictionary("embedded://ko-dic").map(|dictionary| Segmenter::new(Mode::Normal, dictionary, None)))
        .as_ref()
        .map_err(|_| unavailable())?;
    let mut tokens = tokenizer.segment(word.into()).map_err(|_| unavailable())?;
    let mut end = word.len();
    // An ending alone belongs to a verb. Commit it only on reaching a copula.
    let mut ending = false;
    for token in tokens.iter_mut().rev() {
        let start = token.byte_start;
        let pos = token.get_detail(0).unwrap_or("");
        if matches!(pos, "EF" | "EC" | "EP") {
            ending = true;
        } else if pos == "VCP" || pos.starts_with("VCP+") || (!ending && pos.starts_with('J')) {
            end = start;
            ending = false;
        } else {
            break;
        }
    }
    Ok(text[..text.len() - word.len() + end].trim_end_matches(trailing))
}

pub(crate) fn resolve(raw: &str, start_utf16: i64) -> Result<Term<'_>, ApiError> {
    let trimmed = trim_suffix(raw)?;
    Ok(term(if trimmed.is_empty() { raw } else { trimmed }, start_utf16))
}

pub(crate) fn tokenize(text: &str) -> ApiResult {
    if text.is_empty() || text.len() > 65_536 {
        return Err(err(400, "bad_subtitle", "자막 내용을 확인해 주세요."));
    }
    let mut tokens = Vec::new();
    let mut offset = 0;
    for part in text.split_inclusive(char::is_whitespace) {
        let word = trim_suffix(part)?;
        if !word.is_empty() {
            tokens.push(term(word, offset));
        }
        offset += part.encode_utf16().count() as i64;
    }
    Ok(json!({ "tokens": tokens }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chips_and_drag_keep_technical_symbols_and_delimiters() {
        for (text, particle) in [
            ("어텐션(Attention)", "을"),
            ("O(n)", ""),
            ("softmax(x)", "를"),
            ("A[i]", ""),
            ("{x}", ""),
            ("“어텐션”", "을"),
            ("‘어텐션’", ""),
            ("\"attention\"", ""),
            ("'x'", ""),
            ("50%", "를"),
            ("C#", "을"),
            ("C++", "입니다"),
        ] {
            for suffix in ["", particle, &format!("{particle}…。")] {
                let raw = format!("{text}{suffix}");
                let end = 3 + text.encode_utf16().count() as i64;
                let drag = resolve(&raw, 3).unwrap();
                assert_eq!((drag.text, drag.start_utf16, drag.end_utf16), (text, 3, end), "{raw}");
                let chips = tokenize(&format!("😀 {raw}")).unwrap();
                assert_eq!(chips["tokens"][1], json!({"text":text,"start_utf16":3,"end_utf16":end}), "{raw}");
            }
        }
    }

    #[test]
    fn only_the_trailing_particle_or_copula_is_removed() {
        for (input, expected) in [
            ("Multi-Head Latent Attention이라", "Multi-Head Latent Attention"),
            ("창발적 속성입니다.", "창발적 속성"),
            (
                "이 블록을 n번 쌓고 선형 레이어를 추가한 뒤,",
                "이 블록을 n번 쌓고 선형 레이어를 추가한 뒤",
            ),
            ("😀 블록을 레이어를…  ", "😀 블록을 레이어"),
            ("가중합으로는", "가중합"),
            ("기술이에요!", "기술"),
            ("모델이고", "모델"),
            ("쌓고", "쌓고"),
            ("매크로", "매크로"),
            ("국가", "국가"),
            ("프로세서", "프로세서"),
            ("😀", "😀"),
            ("...", "..."),
        ] {
            let term = resolve(input, 3).unwrap();
            assert_eq!(term.text, expected, "{input}");
            assert_eq!((term.start_utf16, term.end_utf16), (3, 3 + expected.encode_utf16().count() as i64));
        }
    }

    #[test]
    fn chip_offsets_follow_the_original_cue_including_spaces_and_surrogates() {
        let tokens = tokenize("😀  블록을\t레이어를,  매크로 …").unwrap();
        assert_eq!(
            tokens["tokens"],
            json!([
                {"text":"😀","start_utf16":0,"end_utf16":2},
                {"text":"블록","start_utf16":4,"end_utf16":6},
                {"text":"레이어","start_utf16":8,"end_utf16":11},
                {"text":"매크로","start_utf16":15,"end_utf16":18}
            ])
        );
    }
}
