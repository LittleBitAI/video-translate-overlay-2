//! The opt-in live benchmark of the diagram router: 28 technical lecture
//! concepts (4 per class, including the six named concepts) routed by
//! `gemini-decision-2` in Korean, in English and through the
//! `gemini-3.1-flash-lite` KO->EN bridge, each under the canonical and the
//! permuted option order. It prints and records sanitized accuracy,
//! option-order consistency, latency and cost per condition under
//! `docs/evidence/subtitle-explainer/decision-routing/`, and reserves and
//! settles every paid call in the shared ledger
//! `docs/evidence/subtitle-explainer/live-budget.json`. Ignored by default
//! because it spends the user's allowance.

use super::*;
use crate::platform::CredentialStore;
use crate::KeyStore;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

const LEDGER: &str = "../docs/evidence/subtitle-explainer/live-budget.json";
const EVIDENCE_DIR: &str = "../docs/evidence/subtitle-explainer/decision-routing";
/// The benchmark's own cap on what it may settle.
const BENCHMARK_CAP_USD: f64 = 0.50;
/// The user's combined cap for this task (decision-2 and flash-lite together).
const COMBINED_CAP_USD: f64 = 1.00;

/// One labelled concept: the class its sentence teaches, and the same slice
/// written in Korean and in English.
pub(super) struct Concept {
    pub id: &'static str,
    pub class: DiagramClass,
    /// `(title, concept, sentence)` in Korean.
    pub ko: (&'static str, &'static str, &'static str),
    /// `(title, concept, sentence)` in English.
    pub en: (&'static str, &'static str, &'static str),
}

/// 28 concepts, four labelled with each of the seven diagram classes. The
/// expected class follows from the class criteria in `decision.rs`.
pub(super) const CONCEPTS: [Concept; 28] = [
    Concept {
        id: "transformer-stack",
        class: DiagramClass::Flow,
        ko: (
            "트랜스포머 블록의 구조",
            "트랜스포머 스택",
            "트랜스포머 스택은 각 블록에서 멀티헤드 어텐션, 층 정규화, 피드포워드 신경망을 차례로 거친 뒤 그 출력을 다음 블록으로 넘깁니다.",
        ),
        en: (
            "Inside the Transformer block",
            "Transformer stack",
            "A Transformer stack runs multi-head attention, then layer normalization, then the feed-forward network in each block, and passes that output up to the next block.",
        ),
    },
    Concept {
        id: "multi-head-latent-attention",
        class: DiagramClass::Flow,
        ko: (
            "메모리를 줄이는 잠재 어텐션",
            "멀티헤드 잠재 어텐션",
            "멀티헤드 잠재 어텐션은 은닉 상태를 하나의 작은 잠재 벡터로 압축해 캐시에 저장한 뒤, 어텐션에서 각 헤드의 쿼리와 키, 값으로 다시 펼칩니다.",
        ),
        en: (
            "Latent attention for smaller caches",
            "Multi-Head Latent Attention",
            "Multi-Head Latent Attention compresses the hidden state into one small latent vector, stores that vector in the cache, and then expands it back into each head's query, key and value during attention.",
        ),
    },
    Concept {
        id: "autoregressive-decoding-loop",
        class: DiagramClass::Flow,
        ko: (
            "한 토큰씩 이어 쓰는 생성",
            "자기회귀 디코딩",
            "자기회귀 디코딩은 방금 샘플링한 토큰을 입력 끝에 붙이고, 다시 순전파를 돌려 다음 토큰을 샘플링하기를 종료 표시가 나올 때까지 반복합니다.",
        ),
        en: (
            "Generating one token at a time",
            "Autoregressive decoding",
            "Autoregressive decoding appends the token it just sampled to the end of the input, runs the forward pass again, and samples the next token, repeating until an end marker appears.",
        ),
    },
    Concept {
        id: "training-step",
        class: DiagramClass::Flow,
        ko: (
            "학습 한 걸음의 순서",
            "학습 단계",
            "학습 단계 하나는 순전파로 손실을 계산하고, 모든 층으로 역전파해 기울기를 구한 다음, 옵티마이저가 가중치를 갱신하고 다음 배치로 넘어갑니다.",
        ),
        en: (
            "One training step in order",
            "Training step",
            "One training step computes the loss in the forward pass, backpropagates gradients through every layer, and then the optimizer updates the weights before the next batch.",
        ),
    },
    Concept {
        id: "rope-rotation-conflict",
        class: DiagramClass::Compare,
        ko: (
            "회전 위치 임베딩의 딜레마",
            "RoPE 회전 충돌",
            "회전 위치 임베딩에서 짧은 파장의 차원 쌍은 가까운 위치를 잘 구분하지만 먼 거리에서 각도가 한 바퀴 돌아 겹치고, 긴 파장의 쌍은 먼 거리를 구분하는 대신 가까운 위치를 뭉개서 두 그룹이 서로 반대로 당깁니다.",
        ),
        en: (
            "The tension inside rotary embeddings",
            "RoPE rotation conflict",
            "With rotary position embeddings, the short-wavelength dimension pairs separate nearby positions well but wrap around and collide at long range, while the long-wavelength pairs keep long distances apart but blur nearby positions, so the two groups pull against each other.",
        ),
    },
    Concept {
        id: "pre-norm-and-post-norm",
        class: DiagramClass::Compare,
        ko: (
            "정규화를 어디에 둘까",
            "프리노름과 포스트노름",
            "프리노름은 층 정규화를 어텐션과 피드포워드 앞에 두고, 포스트노름은 그 뒤에 두며, 두 방식은 학습 안정성과 최종 품질을 서로 맞바꿉니다.",
        ),
        en: (
            "Where the normalization goes",
            "Pre-norm and post-norm",
            "Pre-norm places layer normalization before the attention and feed-forward sublayers, while post-norm places it after them, and the two variants trade training stability against final quality.",
        ),
    },
    Concept {
        id: "dense-and-mixture-of-experts",
        class: DiagramClass::Compare,
        ko: (
            "두 가지 피드포워드 층",
            "밀집 층과 전문가 혼합",
            "밀집 피드포워드 층은 모든 가중치를 모든 토큰에 적용하지만, 전문가 혼합 층은 토큰마다 몇 개의 전문가에게만 보내서 토큰당 계산량과 전체 매개변수를 맞바꿉니다.",
        ),
        en: (
            "Two kinds of feed-forward layer",
            "Dense layers and mixture-of-experts",
            "A dense feed-forward layer applies every weight to every token, while a mixture-of-experts layer routes each token to only a few experts, trading compute per token against total parameters.",
        ),
    },
    Concept {
        id: "encoder-only-and-decoder-only",
        class: DiagramClass::Compare,
        ko: (
            "양방향으로 읽기와 한 방향으로 읽기",
            "인코더 전용과 디코더 전용",
            "인코더 전용 모델은 시퀀스 전체를 양방향으로 읽고, 디코더 전용 모델은 왼쪽에서 오른쪽으로 인과적으로 읽으며, 두 설계는 잘하는 일이 다릅니다.",
        ),
        en: (
            "Reading both ways or one way",
            "Encoder-only and decoder-only models",
            "Encoder-only models read the whole sequence in both directions, while decoder-only models read it causally from left to right, and the two designs are good at different things.",
        ),
    },
    Concept {
        id: "low-rank-projection",
        class: DiagramClass::Matrix,
        ko: (
            "큰 행렬을 두 개의 얇은 행렬로",
            "저랭크 투영",
            "저랭크 투영은 하나의 큰 가중치 행렬을 두 개의 얇은 행렬의 곱으로 바꾸어, 모든 입력 차원과 출력 차원이 중간의 랭크 r 병목에서 만나게 합니다.",
        ),
        en: (
            "One big matrix as two thin ones",
            "Low-rank projection",
            "A low-rank projection replaces one large weight matrix with the product of two thin matrices, so every input dimension and every output dimension meet at a middle rank-r bottleneck.",
        ),
    },
    Concept {
        id: "attention-weight-matrix",
        class: DiagramClass::Matrix,
        ko: (
            "쿼리와 키의 짝마다 하나씩",
            "어텐션 가중치 행렬",
            "어텐션 가중치 행렬은 행의 각 쿼리 위치와 열의 각 키 위치마다, 그 쿼리가 그 키에 주는 어텐션 비중을 담습니다.",
        ),
        en: (
            "One weight for every query-key pair",
            "Attention weight matrix",
            "The attention weight matrix holds, for every query position in its rows and every key position in its columns, the share of attention that query gives that key.",
        ),
    },
    Concept {
        id: "confusion-matrix",
        class: DiagramClass::Matrix,
        ko: (
            "참 클래스와 예측 클래스의 표",
            "혼동 행렬",
            "혼동 행렬은 참 클래스마다 한 행, 예측 클래스마다 한 열을 두고, 각 칸에 그 짝에 속하는 샘플 수를 셉니다.",
        ),
        en: (
            "A table of true and predicted classes",
            "Confusion matrix",
            "A confusion matrix has one row per true class and one column per predicted class, and each cell counts the samples that fell into that pair.",
        ),
    },
    Concept {
        id: "token-embedding-matrix",
        class: DiagramClass::Matrix,
        ko: (
            "토큰과 차원이 만나는 표",
            "토큰 임베딩 행렬",
            "토큰 임베딩 행렬은 어휘 토큰마다 한 행, 은닉 차원마다 한 열을 가져서, 행과 열이 만나는 칸이 그 토큰의 그 차원 값입니다.",
        ),
        en: (
            "Where tokens meet dimensions",
            "Token embedding matrix",
            "The token embedding matrix has one row per vocabulary token and one column per hidden dimension, so the cell at a row and a column is that token's value in that dimension.",
        ),
    },
    Concept {
        id: "emergent-properties-scaling-threshold",
        class: DiagramClass::Plot,
        ko: (
            "규모를 키우면 갑자기 오르는 능력",
            "창발적 속성의 규모 임계점",
            "스케일링 곡선에서 여러 단계를 거치는 과제의 정확도는 컴퓨트가 커질 때까지 거의 0에 머물다가 어느 임계점을 넘으면 가파르게 올라서, 컴퓨트에 대한 정확도 곡선은 뾰족한 무릎을 보입니다.",
        ),
        en: (
            "Abilities that appear past a threshold",
            "Emergent properties scaling threshold",
            "In the scaling curves, accuracy on multi-step tasks stays near zero as compute grows and then rises steeply once it passes a threshold, so a plot of accuracy against compute shows a sharp knee.",
        ),
    },
    Concept {
        id: "learning-rate-schedule",
        class: DiagramClass::Plot,
        ko: (
            "학습률을 줄여 가는 곡선",
            "학습률 스케줄",
            "학습률은 처음 천 스텝 동안 높게 유지되다가, 남은 학습 구간에서 코사인 곡선을 따라 거의 0까지 내려갑니다.",
        ),
        en: (
            "A curve for the learning rate",
            "Learning-rate schedule",
            "The learning rate stays high for the first thousand steps and then follows a cosine curve down to almost zero over the rest of training.",
        ),
    },
    Concept {
        id: "chinchilla-scaling-law",
        class: DiagramClass::Plot,
        ko: (
            "모델 크기에 따른 손실 곡선",
            "친칠라 스케일링 법칙",
            "주어진 컴퓨트 예산에서 모델 크기에 따른 손실은 내려가다 다시 올라가고, 가장 낮은 점이 학습 토큰당 최적 매개변수 수를 알려 줍니다.",
        ),
        en: (
            "Loss against model size",
            "Chinchilla scaling law",
            "For a fixed compute budget, the loss as a function of model size falls and then rises again, and its lowest point gives the best number of parameters per training token.",
        ),
    },
    Concept {
        id: "training-loss-curve",
        class: DiagramClass::Plot,
        ko: (
            "훈련 손실이 내려가는 곡선",
            "훈련 손실 곡선",
            "백 스텝마다 기록한 훈련 손실은 3.2에서 1.8까지 완만하게 내려가고, 학습이 이어질수록 곡선이 평평해집니다.",
        ),
        en: (
            "How the training loss falls",
            "Training loss curve",
            "The training loss logged every hundred steps falls smoothly from 3.2 to 1.8, and the curve flattens as the run continues.",
        ),
    },
    Concept {
        id: "kv-cache-bottleneck",
        class: DiagramClass::Bars,
        ko: (
            "메모리를 먹는 범인은 캐시",
            "KV 캐시 병목",
            "8k 문맥에서 가중치는 약 2GB, KV 캐시는 약 10GB, 활성화는 약 1GB를 차지해서, 배치 크기를 막는 병목은 캐시입니다.",
        ),
        en: (
            "Which component eats the memory",
            "KV cache bottleneck",
            "At an 8k context the weights take about 2 GB, the KV cache takes about 10 GB and the activations take about 1 GB, so the cache is the component that limits the batch size.",
        ),
    },
    Concept {
        id: "latency-per-stage",
        class: DiagramClass::Bars,
        ko: (
            "단계마다 걸리는 시간",
            "단계별 지연 시간",
            "요청당 900ms 가운데 토큰화가 40ms, 모델 순전파가 780ms, 후처리가 80ms를 차지합니다.",
        ),
        en: (
            "Time spent in each stage",
            "Latency per stage",
            "Of the 900 ms per request, tokenization takes 40 ms, the model forward pass takes 780 ms and post-processing takes 80 ms.",
        ),
    },
    Concept {
        id: "parameters-per-block",
        class: DiagramClass::Bars,
        ko: (
            "블록이 차지하는 매개변수",
            "블록별 매개변수 수",
            "임베딩 행렬이 0.5B, 어텐션 블록이 2.1B, 피드포워드 블록이 5.5B의 매개변수를 가집니다.",
        ),
        en: (
            "Parameters held by each block",
            "Parameters per block",
            "The embedding matrix holds 0.5B parameters, the attention blocks 2.1B and the feed-forward blocks 5.5B.",
        ),
    },
    Concept {
        id: "tokens-per-prompt",
        class: DiagramClass::Bars,
        ko: (
            "프롬프트마다 다른 토큰 수",
            "프롬프트별 토큰 수",
            "이 배치의 프롬프트는 각각 120, 480, 90, 1300 토큰이라서 가장 긴 프롬프트가 가장 짧은 것의 열 배가 넘습니다.",
        ),
        en: (
            "How many tokens each prompt holds",
            "Tokens per prompt",
            "In this batch the prompts hold 120, 480, 90 and 1,300 tokens, so the longest prompt is more than ten times the shortest.",
        ),
    },
    Concept {
        id: "softmax-temperature",
        class: DiagramClass::Visual,
        ko: (
            "온도를 바꿔 보는 분포",
            "소프트맥스 온도",
            "온도 슬라이더를 올리거나 내리면 다음 토큰 후보들의 소프트맥스 분포가 날카로워지거나 평평해지는 것을 바로 볼 수 있습니다.",
        ),
        en: (
            "Watching the distribution change",
            "Softmax temperature",
            "Raise or lower the temperature slider and the softmax distribution over the next-token candidates sharpens or flattens while you watch.",
        ),
    },
    Concept {
        id: "beam-search-width",
        class: DiagramClass::Visual,
        ko: (
            "빔을 넓혀 보는 탐색",
            "빔 탐색 폭",
            "빔 폭을 하나에서 다섯까지 바꿔 보면서 어느 후보 경로가 살아남고 어느 것이 잘리는지 위치마다 지켜봅니다.",
        ),
        en: (
            "Widening the search step by step",
            "Beam search width",
            "Step the beam width from one to five and watch which candidate paths survive and which are pruned at each position.",
        ),
    },
    Concept {
        id: "dropout-mask",
        class: DiagramClass::Visual,
        ko: (
            "유닛을 껐다 켜 보기",
            "드롭아웃 마스크",
            "드롭아웃을 켜고 끄면 각 순전파에서 어느 은닉 유닛이 꺼지는지 볼 수 있습니다.",
        ),
        en: (
            "Turning units on and off",
            "Dropout mask",
            "Toggle the dropout on and off and you can see which hidden units are dropped at each pass.",
        ),
    },
    Concept {
        id: "causal-attention-mask",
        class: DiagramClass::Visual,
        ko: (
            "마스크를 켜고 끄며 보기",
            "인과 어텐션 마스크",
            "인과 마스크를 켜고 끄면 대각선 위쪽의 허용되는 어텐션 칸들이 나타났다 사라지는 것을 볼 수 있습니다.",
        ),
        en: (
            "Switching the mask on and off",
            "Causal attention mask",
            "Switch the causal mask on and off and watch the allowed attention cells above the diagonal appear and disappear.",
        ),
    },
    Concept {
        id: "perplexity",
        class: DiagramClass::None,
        ko: (
            "모델이 얼마나 놀랐는가",
            "퍼플렉서티",
            "퍼플렉서티는 모델이 평가용 텍스트의 토큰마다 준 음의 로그 가능도의 평균을 지수로 취한 값이라서, 낮을수록 모델이 덜 놀랐다는 뜻입니다.",
        ),
        en: (
            "How surprised the model is",
            "Perplexity",
            "Perplexity is the exponential of the average negative log-likelihood the model assigns to each token of a held-out text, so a lower number means the model was less surprised.",
        ),
    },
    Concept {
        id: "inductive-bias",
        class: DiagramClass::None,
        ko: (
            "알고리즘이 미리 하는 가정",
            "귀납적 편향",
            "귀납적 편향은 학습 알고리즘이 데이터에 대해 미리 하는 가정으로, 매끄러움이나 국소성처럼 보지 못한 예제에서도 일반화하게 해 주는 것입니다.",
        ),
        en: (
            "The assumption a learner starts with",
            "Inductive bias",
            "An inductive bias is the assumption a learning algorithm makes about the data, such as smoothness or locality, so that it can generalize beyond the examples it saw.",
        ),
    },
    Concept {
        id: "overfitting",
        class: DiagramClass::None,
        ko: (
            "예제를 외워 버리는 것",
            "과적합",
            "과적합은 신경망이 잡음을 포함한 훈련 예제를 그대로 외워 버려서, 새 데이터로 이어지는 패턴을 배우지 못하는 것입니다.",
        ),
        en: (
            "Memorizing the examples",
            "Overfitting",
            "Overfitting means the network memorizes the particular training examples, noise included, instead of learning the pattern that carries over to new data.",
        ),
    },
    Concept {
        id: "zero-shot-prompting",
        class: DiagramClass::None,
        ko: (
            "예시 없이 시키기",
            "제로샷 프롬프팅",
            "제로샷 프롬프팅은 프롬프트에 예시를 하나도 주지 않고 지시만으로 모델에게 과제를 시키는 것입니다.",
        ),
        en: (
            "Asking without examples",
            "Zero-shot prompting",
            "Zero-shot prompting asks the model to do the task with instructions only, giving it no worked examples in the prompt.",
        ),
    },
];

/// Writes the ledger with each attempt on one line: at this size the pretty
/// printer would spread a few thousand lines across the file.
fn save_ledger(path: &Path, value: &Value) {
    let object = value.as_object().expect("the ledger is an object");
    let keys: Vec<&String> = object.keys().collect();
    let mut out = String::from("{\n");
    for (i, key) in keys.iter().enumerate() {
        out.push_str(&format!("  \"{key}\": "));
        let field = &object[*key];
        if *key == "attempts" {
            let items = field.as_array().expect("attempts is a list");
            out.push_str("[\n");
            for (j, item) in items.iter().enumerate() {
                out.push_str("    ");
                out.push_str(&serde_json::to_string(item).expect("an attempt"));
                out.push_str(if j + 1 == items.len() { "\n" } else { ",\n" });
            }
            out.push_str("  ]");
        } else {
            out.push_str(&serde_json::to_string_pretty(field).expect("a ledger field").replace('\n', "\n  "));
        }
        out.push_str(if i + 1 == keys.len() { "\n" } else { ",\n" });
    }
    out.push_str("}\n");
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, out).expect("write the ledger temp file");
    fs::rename(&tmp, path).expect("replace the ledger");
}

/// The shared ledger lock: `explanation_live_tests.rs` takes the same file, so
/// two ignored live checks never read or write the ledger at once.
const LEDGER_LOCK: &str = "../target/explanation-budget.lock";

/// Takes the exclusive lock on the shared budget ledger, or names its holder.
fn ledger_lock(path: &str) -> Result<fs::File, String> {
    let file = fs::File::create(path).map_err(|e| format!("the budget lock {path}: {e}"))?;
    file.try_lock().map_err(|e| format!("the shared budget lock {path} is held by another live check: {e}"))?;
    Ok(file)
}

/// The shared ledger plus this task's caps: every paid call reserves its worst
/// case before dispatch and settles from the reported usage after it.
struct Budget {
    path: PathBuf,
    value: Value,
    /// This task's settled spend (decision-2 and flash-lite together).
    settled: f64,
    /// `remaining_usd` before the reservation now held, if any.
    remaining_before: Option<f64>,
    /// Held for the whole run so a concurrent live check cannot write the
    /// ledger; dropped last.
    _lock: fs::File,
}

impl Budget {
    fn load(path: &str, lock_path: &str) -> Budget {
        let lock = ledger_lock(lock_path).unwrap_or_else(|why| panic!("{why}"));
        let path = PathBuf::from(path);
        let mut value: Value = serde_json::from_slice(&fs::read(&path).expect("the shared ledger")).expect("ledger JSON");
        assert_eq!(value["authorization_usd"], 5, "the shared authorization");
        assert_eq!(value["reservations"], json!([]), "the ledger starts with no unresolved reservation");
        if value.get("task_budgets").is_none() {
            value["task_budgets"] = json!({});
        }
        if value["task_budgets"].get("decision_routing").is_none() {
            value["task_budgets"]["decision_routing"] = json!({
                "combined_cap_usd": COMBINED_CAP_USD,
                "benchmark_cap_usd": BENCHMARK_CAP_USD,
                "settled_usd": 0.0,
                "attempts": 0,
            });
        }
        let task = &value["task_budgets"]["decision_routing"];
        assert_eq!(task["combined_cap_usd"], COMBINED_CAP_USD);
        assert_eq!(task["benchmark_cap_usd"], BENCHMARK_CAP_USD);
        assert_eq!(task["attempts"], 0, "the decision-routing benchmark already ran against this ledger; its recorded evidence is final and a second run would spend the cap again");
        let settled = task["settled_usd"].as_f64().expect("task settled_usd");
        Budget { path, value, settled, remaining_before: None, _lock: lock }
    }

    fn save(&self) {
        save_ledger(&self.path, &self.value);
    }

    /// Holds the worst case of one request in the ledger before dispatch. A
    /// request whose worst case would pass the benchmark's cap, the user's
    /// combined cap, or the authorization left in the ledger is refused with
    /// nothing reserved and nothing sent.
    fn reserve(&mut self, id: &str, max_usd: f64) -> Result<(), String> {
        if self.remaining_before.is_some() {
            return Err(format!("{id}: a reservation is still held"));
        }
        let Some(remaining) = self.value["remaining_usd"].as_f64() else {
            return Err(format!("{id}: the ledger has no remaining_usd"));
        };
        if self.settled + max_usd > BENCHMARK_CAP_USD + 1e-12 {
            return Err(format!(
                "{id}: a {max_usd} USD reservation after {} USD settled passes the benchmark's {BENCHMARK_CAP_USD} USD cap",
                self.settled
            ));
        }
        if self.settled + max_usd > COMBINED_CAP_USD + 1e-12 {
            return Err(format!(
                "{id}: a {max_usd} USD reservation after {} USD settled passes the user's {COMBINED_CAP_USD} USD combined cap",
                self.settled
            ));
        }
        if remaining < max_usd {
            return Err(format!("{id}: the shared ledger cannot hold a {max_usd} USD reservation ({remaining} USD remaining)"));
        }
        self.value["reservations"] = json!([{"id": id, "task": "decision_routing", "max_usd": max_usd}]);
        self.value["remaining_usd"] = json!(remaining - max_usd);
        self.remaining_before = Some(remaining);
        self.save();
        Ok(())
    }

    /// Records one settled call and writes the ledger, and only then checks
    /// the caps: a settlement that passes a cap fails the run with its charge
    /// already recorded and the reservation cleared. `charge` is the reported
    /// usage's charge, or the reservation's maximum when the provider reported
    /// no usage at all (unknown is never free).
    fn settle(&mut self, mut attempt: Value, charge: f64) -> Result<(), String> {
        let Some(remaining) = self.remaining_before.take() else {
            return Err("a reservation precedes a settlement".into());
        };
        attempt["charged_usd"] = json!(charge);
        self.value["attempts"].as_array_mut().expect("attempts").push(attempt);
        self.value["reservations"] = json!([]);
        self.value["remaining_usd"] = json!(remaining - charge);
        self.value["settled_usd"] = json!(self.value["settled_usd"].as_f64().unwrap_or(0.0) + charge);
        self.settled += charge;
        let task = &mut self.value["task_budgets"]["decision_routing"];
        task["settled_usd"] = json!(self.settled);
        task["attempts"] = json!(task["attempts"].as_u64().unwrap_or(0) + 1);
        self.save();
        if self.settled > BENCHMARK_CAP_USD + 1e-12 {
            return Err(format!("the benchmark passed its {BENCHMARK_CAP_USD} USD cap: {} USD settled", self.settled));
        }
        if self.settled > COMBINED_CAP_USD + 1e-12 {
            return Err(format!("the benchmark passed the user's {COMBINED_CAP_USD} USD combined cap: {} USD settled", self.settled));
        }
        Ok(())
    }
}

/// The most one decision call can bill: the model's full input limit at the
/// decision rate (its output is always zero tokens).
fn decision_reserve_max() -> f64 {
    MAX_INPUT_TOKENS as f64 * INPUT_USD_PER_MILLION / 1e6
}

/// The most the bridge can bill: flash-lite's full input limit at the
/// translation input rate plus the bridge's output ceiling at the output rate.
fn bridge_reserve_max() -> f64 {
    1_048_576.0 * crate::gemini::INPUT_USD_PER_MILLION / 1e6 + MAX_TRANSLATE_OUTPUT_TOKENS as f64 * crate::gemini::OUTPUT_USD_PER_MILLION / 1e6
}

fn error_state(error: &RouteError) -> &'static str {
    match error {
        RouteError::Key { .. } => "key_rejected",
        RouteError::Unavailable { .. } => "unavailable",
        RouteError::Invalid { .. } => "invalid",
    }
}

#[test]
#[ignore = "live provider benchmark: spends the shared US$5 allowance and needs the device Gemini key"]
fn live_decision_routing_benchmark() {
    let key = CredentialStore::default().get().expect("the device credential store").expect("a Gemini key is stored on this device");
    let base = crate::GEMINI_BASE_URL;
    let head = std::process::Command::new("git")
        .args(["rev-parse", "HEAD"])
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
        .unwrap_or_else(|| "unknown".into());
    let date = time::OffsetDateTime::now_utc().date().to_string();
    assert_eq!(CONCEPTS.len(), 28);

    let mut budget = Budget::load(LEDGER, LEDGER_LOCK);
    let mut rows: Vec<Value> = Vec::new();
    let mut bridges: Vec<Value> = Vec::new();
    let mut unknown_usage = 0u32;
    let mut failed = 0u32;
    let mut routed_ok = 0u32;
    let mut last_failure = String::new();

    for concept in CONCEPTS.iter() {
        let korean = concept_slice(concept.ko.0, concept.ko.1, concept.ko.2).expect("a Korean concept slice");
        let english = concept_slice(concept.en.0, concept.en.1, concept.en.2).expect("an English concept slice");

        // The bridge runs once per concept: both option orders route the same
        // English text it returns.
        let id = format!("dr-{}-bridge", concept.id);
        let max = bridge_reserve_max();
        budget.reserve(&id, max).unwrap_or_else(|why| panic!("the bridge is not dispatched: {why}"));
        let started = Instant::now();
        let result = translate_slice(base, &key, &korean);
        let latency = started.elapsed().as_millis() as u64;
        let (translated, state, cost) = match &result {
            Ok((text, spent)) => (Some(text.clone()), "succeeded", *spent),
            Err(error) => (None, error_state(error), error.cost()),
        };
        let krw = cost.krw();
        let usd = krw.map(|value| value / KRW_PER_USD);
        let charge = usd.unwrap_or(max);
        if usd.is_none() {
            unknown_usage += 1;
        }
        if state != "succeeded" {
            failed += 1;
        }
        if let Err(error) = &result {
            last_failure = format!("{id}: {}: {}", state, error.detail());
            println!("BENCH failed {last_failure}");
        }
        let mut record = json!({
            "id": id, "task": "decision_routing", "kind": "bridge", "model": TRANSLATION_MODEL,
            "concept": concept.id, "state": state, "latency_ms": latency,
            "input_tokens": cost.translation_usage().map(|usage| usage.input),
            "output_tokens": cost.translation_usage().map(|usage| usage.output),
            "cost_usd": usd, "cost_krw": krw, "charged_usd": charge,
        });
        if let Some(text) = &translated {
            record["translated"] = json!({"title": &text.title, "concept": &text.concept, "sentence": &text.sentence});
        }
        bridges.push(record.clone());
        if let Err(why) = budget.settle(record, charge) {
            panic!("{why}");
        }

        let routes: [(&str, Option<&ConceptSlice>); 3] = [("ko", Some(&korean)), ("en", Some(&english)), ("ko_en", translated.as_ref())];
        for (condition, slice) in routes {
            for (order_name, order) in [("canonical", OptionOrder::canonical()), ("permuted", OptionOrder::permuted())] {
                let id = format!("dr-{}-{condition}-{order_name}", concept.id);
                let Some(slice) = slice else {
                    // The bridge failed, so this condition had no slice to route.
                    failed += 1;
                    rows.push(json!({
                        "concept": concept.id, "expected": concept.class.key(), "condition": condition, "order": order_name,
                        "chosen": null, "confidence": null, "latency_ms": 0, "decision_input_tokens": null,
                        "cost_usd": null, "charged_usd": 0.0, "state": "no_slice",
                    }));
                    continue;
                };
                let max = decision_reserve_max();
                budget.reserve(&id, max).unwrap_or_else(|why| panic!("the route is not dispatched: {why}"));
                let started = Instant::now();
                let result = route(base, &key, slice, RoutingLanguage::DirectKorean, &order);
                let latency = started.elapsed().as_millis() as u64;
                let (chosen, confidence, state, cost) = match &result {
                    Ok(routed) => (Some(routed.class), Some(routed.confidence), "succeeded", routed.cost),
                    Err(error) => (None, None, error_state(error), error.cost()),
                };
                let krw = cost.krw();
                let usd = krw.map(|value| value / KRW_PER_USD);
                let charge = usd.unwrap_or(max);
                if usd.is_none() {
                    unknown_usage += 1;
                }
                if state != "succeeded" {
                    failed += 1;
                }
                if let Some(error) = result.as_ref().err() {
                    last_failure = format!("{id}: {state}: {}", error.detail());
                    println!("BENCH failed {last_failure}");
                }
                rows.push(json!({
                    "concept": concept.id, "expected": concept.class.key(), "condition": condition, "order": order_name,
                    "chosen": chosen.map(|class| class.key()), "confidence": confidence, "latency_ms": latency,
                    "decision_input_tokens": cost.decision_usage().map(|usage| usage.input),
                    "cost_usd": usd, "charged_usd": charge, "state": state,
                }));
                let attempt = json!({
                    "id": id, "task": "decision_routing", "kind": "route", "model": MODEL,
                    "concept": concept.id, "condition": condition, "order": order_name,
                    "input_tokens": cost.decision_usage().map(|usage| usage.input),
                    "cost_usd": usd, "cost_krw": krw, "state": state,
                });
                if let Err(why) = budget.settle(attempt, charge) {
                    panic!("{why}");
                }
                if result.is_ok() {
                    routed_ok += 1;
                }
                if routed_ok == 0 && failed >= 3 {
                    panic!("the provider refused the first calls; stopping before more spend ({last_failure})");
                }
            }
        }
    }

    let rows_for = |condition: &str| -> Vec<&Value> { rows.iter().filter(|row| row["condition"] == condition).collect() };
    let scores = |condition: &str| -> RoutingScores {
        let selected = rows_for(condition);
        assert_eq!(selected.len(), CONCEPTS.len() * 2, "{condition} routed every concept in both orders");
        let hits = selected.iter().filter(|row| row["chosen"] == row["expected"]).count();
        let consistent = CONCEPTS
            .iter()
            .filter(|concept| {
                let pick = |order: &str| selected.iter().find(|row| row["concept"] == concept.id && row["order"] == order).map(|row| row["chosen"].clone());
                matches!((pick("canonical"), pick("permuted")), (Some(a), Some(b)) if !a.is_null() && a == b)
            })
            .count();
        RoutingScores { accuracy: hits as f64 / selected.len() as f64, consistency: consistent as f64 / CONCEPTS.len() as f64 }
    };
    let korean = scores("ko");
    let english = scores("en");
    let translated = scores("ko_en");
    let mode = language_policy(korean, english, translated);

    let bridge_charges: f64 = bridges.iter().map(|bridge| bridge["charged_usd"].as_f64().unwrap_or(0.0)).sum();
    let bridge_latency: f64 = bridges.iter().map(|bridge| bridge["latency_ms"].as_u64().unwrap_or(0)).sum::<u64>() as f64 / bridges.len().max(1) as f64;
    let condition_summary = |condition: &str| -> Value {
        let selected = rows_for(condition);
        let order_rows = |order: &str| -> Vec<&Value> { selected.iter().filter(|row| row["order"] == order).copied().collect() };
        let accuracy = |want: &[&Value]| -> f64 { want.iter().filter(|row| row["chosen"] == row["expected"]).count() as f64 / want.len().max(1) as f64 };
        let latency = |want: &[&Value]| -> f64 { want.iter().map(|row| row["latency_ms"].as_u64().unwrap_or(0)).sum::<u64>() as f64 / want.len().max(1) as f64 };
        let canonical = order_rows("canonical");
        let permuted = order_rows("permuted");
        let score = scores(condition);
        let routing_usd: f64 = selected.iter().map(|row| row["charged_usd"].as_f64().unwrap_or(0.0)).sum();
        let (translation_usd, translation_ms) = if condition == "ko_en" { (bridge_charges, Value::from(bridge_latency)) } else { (0.0, Value::Null) };
        json!({
            "routing_calls": selected.len(),
            "translation_calls": if condition == "ko_en" { bridges.len() } else { 0 },
            "accuracy": score.accuracy,
            "order_consistency": score.consistency,
            "canonical_accuracy": accuracy(&canonical),
            "permuted_accuracy": accuracy(&permuted),
            "mean_routing_latency_ms": latency(&selected),
            "canonical_latency_ms": latency(&canonical),
            "permuted_latency_ms": latency(&permuted),
            "mean_translation_latency_ms": translation_ms,
            "routing_cost_usd": routing_usd,
            "translation_cost_usd": translation_usd,
            "cost_usd": routing_usd + translation_usd,
            "cost_krw": (routing_usd + translation_usd) * KRW_PER_USD,
        })
    };

    let spend = json!({
        "benchmark_cap_usd": BENCHMARK_CAP_USD,
        "combined_cap_usd": COMBINED_CAP_USD,
        "benchmark_settled_usd": budget.settled,
        "ledger_settled_usd": budget.value["settled_usd"],
        "ledger_remaining_usd": budget.value["remaining_usd"],
    });
    let summary = json!({
        "task": "decision-routing",
        "date_utc": date,
        "tested_head": head,
        "model": MODEL,
        "translation_model": TRANSLATION_MODEL,
        "concepts": CONCEPTS.len(),
        "classes": DiagramClass::ALL.iter().map(|class| class.key()).collect::<Vec<_>>(),
        "orders": ["canonical", "permuted"],
        "conditions": {
            "ko": condition_summary("ko"),
            "en": condition_summary("en"),
            "ko_en": condition_summary("ko_en"),
        },
        "policy": {
            "rule": "translate_to_english when direct Korean trails English or KO->EN by 5 percentage points or more on accuracy or order consistency; otherwise direct_korean",
            "accuracy_gap": english.accuracy.max(translated.accuracy) - korean.accuracy,
            "consistency_gap": english.consistency.max(translated.consistency) - korean.consistency,
            "default_mode": mode.key(),
        },
        "spend": spend,
        "unknown_usage_calls": unknown_usage,
        "failed_calls": failed,
    });
    let results = json!({
        "task": "decision-routing",
        "date_utc": date,
        "tested_head": head,
        "model": MODEL,
        "translation_model": TRANSLATION_MODEL,
        "rows": rows,
        "bridges": bridges,
        "spend": spend,
    });

    let dir = PathBuf::from(EVIDENCE_DIR);
    fs::create_dir_all(&dir).expect("the evidence folder");
    fs::write(dir.join("summary.json"), serde_json::to_string_pretty(&summary).expect("summary JSON") + "\n").expect("write summary.json");
    fs::write(dir.join("results.json"), serde_json::to_string_pretty(&results).expect("results JSON") + "\n").expect("write results.json");

    for condition in ["ko", "en", "ko_en"] {
        let entry = &summary["conditions"][condition];
        println!(
            "BENCH {condition}: accuracy={:.4} consistency={:.4} routing_ms={:.0} cost_usd={:.6}",
            entry["accuracy"].as_f64().unwrap(),
            entry["order_consistency"].as_f64().unwrap(),
            entry["mean_routing_latency_ms"].as_f64().unwrap(),
            entry["cost_usd"].as_f64().unwrap(),
        );
    }
    println!(
        "BENCH policy: default={} accuracy_gap={:.4} consistency_gap={:.4}",
        mode.key(),
        summary["policy"]["accuracy_gap"].as_f64().unwrap(),
        summary["policy"]["consistency_gap"].as_f64().unwrap()
    );
    println!(
        "BENCH spend: benchmark_settled_usd={:.6} ledger_settled_usd={:.8} ledger_remaining_usd={:.8} unknown_usage={unknown_usage} failed={failed}",
        budget.settled,
        budget.value["settled_usd"].as_f64().unwrap(),
        budget.value["remaining_usd"].as_f64().unwrap(),
    );
    println!("BENCH evidence: {EVIDENCE_DIR}/summary.json and results.json; tested head {head}");

    assert_eq!(failed, 0, "the benchmark recorded failed calls; read {EVIDENCE_DIR}/results.json");
    assert_eq!(unknown_usage, 0, "a dispatched call reported no usage; read {EVIDENCE_DIR}/results.json");
}

/// A throwaway ledger with the shared ledger's shape, for the budget's own
/// checks: each test names its own file and lock so they never meet.
fn scratch_ledger(name: &str, task_settled: f64) -> (PathBuf, PathBuf) {
    let base = std::env::temp_dir().join(format!("vto-decision-budget-{}-{name}", std::process::id()));
    let path = base.with_extension("json");
    let ledger = json!({
        "authorization_usd": 5,
        "settled_usd": 0.02803275 + task_settled,
        "remaining_usd": 5.0 - 0.02803275 - task_settled,
        "reservations": [],
        "attempts": [],
        "task_budgets": {"decision_routing": {
            "benchmark_cap_usd": BENCHMARK_CAP_USD,
            "combined_cap_usd": COMBINED_CAP_USD,
            "settled_usd": task_settled,
            "attempts": 0,
        }},
    });
    fs::write(&path, ledger.to_string()).unwrap();
    (path, base.with_extension("lock"))
}

fn drop_scratch(path: &Path, lock: &Path) {
    let _ = fs::remove_file(path);
    let _ = fs::remove_file(lock);
}

#[test]
fn a_reservation_that_would_pass_a_cap_is_refused_before_anything_is_reserved() {
    // 0.30 USD already settled: the bridge's 0.26368 USD worst case passes the
    // benchmark's 0.50 USD cap.
    let (path, lock) = scratch_ledger("caps", 0.30);
    let mut budget = Budget::load(path.to_str().unwrap(), lock.to_str().unwrap());
    let before = fs::read(&path).unwrap();
    let refused = budget.reserve("dr-bridge", bridge_reserve_max()).unwrap_err();
    assert!(refused.contains("0.5 USD cap"), "{refused}");
    assert_eq!(budget.value["reservations"], json!([]), "a refused request holds no reservation");
    assert_eq!(fs::read(&path).unwrap(), before, "a refused request writes nothing to the ledger");
    // A decision call's 0.0262144 USD worst case still fits the 0.50 cap.
    budget.reserve("dr-route", decision_reserve_max()).unwrap();
    let reserved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(reserved["reservations"].as_array().unwrap().len(), 1);
    drop_scratch(&path, &lock);
}

#[test]
fn a_settlement_that_passes_a_cap_is_recorded_before_the_run_fails() {
    // 0.47 USD settled: the 0.0262144 USD decision reservation fits the 0.50
    // cap, and a reported charge larger than that reservation passes the cap.
    let (path, lock) = scratch_ledger("settle", 0.47);
    let mut budget = Budget::load(path.to_str().unwrap(), lock.to_str().unwrap());
    budget.reserve("dr-route", decision_reserve_max()).unwrap();
    let why = budget.settle(json!({"id": "dr-route", "task": "decision_routing"}), 0.04).unwrap_err();
    assert!(why.contains("0.5 USD cap"), "{why}");
    // The charge was written before the cap failed the run: the reservation is
    // settled and cleared and the attempt is recorded.
    let saved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(saved["reservations"], json!([]), "the reservation is cleared");
    assert_eq!(saved["attempts"].as_array().unwrap().len(), 1, "the incurred charge is recorded");
    assert_eq!(saved["attempts"][0]["charged_usd"], 0.04);
    assert!((saved["task_budgets"]["decision_routing"]["settled_usd"].as_f64().unwrap() - (0.47 + 0.04)).abs() < 1e-12);
    drop_scratch(&path, &lock);
}

#[test]
fn the_ledger_lock_excludes_a_second_live_check() {
    let (path, lock) = scratch_ledger("lock", 0.0);
    let held = ledger_lock(lock.to_str().unwrap()).expect("the first live check takes the lock");
    assert!(ledger_lock(lock.to_str().unwrap()).is_err(), "a second live check cannot take the ledger while it is held");
    drop(held);
    assert!(ledger_lock(lock.to_str().unwrap()).is_ok(), "the lock is free again after its holder lets go");
    drop_scratch(&path, &lock);
}
