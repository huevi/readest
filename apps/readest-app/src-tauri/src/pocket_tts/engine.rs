// Inference for Kyutai's Pocket TTS English v4 checkpoint and built-in Alba
// voice. The checkpoint and voice-cache layouts follow Pocket TTS v4.0.1.
use anyhow::{bail, Context, Result};
use ptts::flow_lm::{FlowLMState, Rng, StepInput};
use ptts::tok::Tok;
use ptts::transformer::{LayerAttentionState, StreamingMHAState, StreamingTransformerState};
use ptts::tts_model::{
    prepare_text_prompt, split_into_best_sentences, TTSConfig, TTSModel, TTSState,
};
use ptts::Tokenizer;
use rand::SeedableRng;
use rand_distr::{Distribution, StandardNormal};
use safetensors::{Dtype, SafeTensors};
use std::{collections::HashMap, path::Path, sync::Arc};
use xn::{CpuDevice, Tensor, Unquantized};

type Backend = Unquantized<f32, CpuDevice>;

struct Noise(rand::rngs::StdRng);

impl Rng for Noise {
    fn sample(&mut self) -> f32 {
        let sample: f32 = StandardNormal.sample(&mut self.0);
        sample * 0.3_f32.sqrt()
    }
}

pub(super) struct Engine {
    model: TTSModel<Backend>,
    tokenizer: Arc<Tok>,
    voice: StreamingTransformerState<f32, CpuDevice>,
    voice_len: usize,
    rng: Noise,
}

struct SharedTokenizer(Arc<Tok>);

impl Tokenizer for SharedTokenizer {
    fn encode(&self, text: &str) -> xn::Result<Vec<u32>> {
        self.0.encode(text)
    }

    fn decode(&self, ids: &[u32]) -> xn::Result<String> {
        self.0.decode(ids)
    }
}

impl Engine {
    pub(super) fn load(assets: &Path) -> Result<Self> {
        let config: TTSConfig = serde_json::from_str(include_str!("model.json"))?;
        let tokenizer = Arc::new(Tok::open(&assets.join("tokenizer.json"))?);
        let weights =
            xn::nn::VB::load_with_key_map(&[assets.join("model.safetensors")], xn::CPU, |key| {
                if key == "flow_lm.bos_before_voice" {
                    Some("flow_lm.condition_provider.conditioners.speaker_wavs.sink".into())
                } else {
                    ptts::loader::remap_key(key)
                }
            })?;
        let model = TTSModel::load(
            &weights.root(),
            Box::new(SharedTokenizer(tokenizer.clone())),
            &config,
            &HashMap::new(),
        )?;
        let (voice, voice_len) = load_alba(assets)?;
        Ok(Self {
            model,
            tokenizer,
            voice,
            voice_len,
            rng: Noise(rand::rngs::StdRng::from_os_rng()),
        })
    }

    pub(super) fn wav(&mut self, text: &str) -> Result<Vec<u8>> {
        let mut pcm = Vec::new();
        let text = text.replace(['’', '‘'], "'");
        for sentence in split_into_best_sentences(self.tokenizer.as_ref(), &text, Some(50))? {
            let (mut prompt, tail_frames) = prepare_text_prompt(&sentence);
            if prompt.split_whitespace().count() < 5 {
                prompt.insert_str(0, "        ");
            }
            let tokens = self.tokenizer.encode(&prompt)?;
            if tokens.is_empty() {
                continue;
            }
            // Pocket TTS v4 uses a 12.5 Hz codec and budgets roughly three
            // text tokens per second, plus two seconds for the end of speech.
            let max_frames = ((tokens.len() as f64 / 3.0 + 2.0) * 12.5).ceil() as usize;
            let mut state = TTSState {
                flow_lm_state: FlowLMState {
                    transformer_state: self
                        .voice
                        .with_seq_budget(self.voice_len + tokens.len() + max_frames)?,
                    conditions: None,
                },
            };
            self.model.prompt_text(&mut state, &tokens)?;
            let mut latents = Vec::new();
            let mut end = None;
            for frame in 0..max_frames {
                let input = match latents.last() {
                    None => StepInput::Bos { batch: 1 },
                    Some(latent) => StepInput::Latent(latent),
                };
                let (latent, is_eos) =
                    self.model.generate_step(&mut state, input, &mut self.rng)?;
                if is_eos && frame >= 6 && end.is_none() {
                    end = Some(frame + tail_frames + 2);
                }
                if end.is_some_and(|end| frame >= end) {
                    break;
                }
                latents.push(latent);
            }
            if latents.is_empty() {
                continue;
            }
            let mut mimi = self.model.init_mimi_state(1)?;
            let refs: Vec<_> = latents.iter().collect();
            let batch = Tensor::cat(&refs, 1)?;
            pcm.extend(self.model.decode_latent(&batch, &mut mimi)?.to_vec()?);
        }
        if pcm.is_empty() {
            bail!("Pocket TTS produced no audio");
        }
        let mut wav = Vec::new();
        ptts::wav::write_pcm_as_wav(&mut wav, &pcm, self.model.sample_rate() as u32, 1)?;
        Ok(wav)
    }
}

fn load_alba(assets: &Path) -> Result<(StreamingTransformerState<f32, CpuDevice>, usize)> {
    let bytes = std::fs::read(assets.join("alba.safetensors"))?;
    let voice = SafeTensors::deserialize(&bytes)?;
    let mut layer_states = Vec::new();
    let mut voice_len = None;
    for layer in 0..6 {
        let prefix = format!("transformer.layers.{layer}.self_attn");
        let cache = voice.tensor(&format!("{prefix}/cache"))?;
        let &[2, 1, capacity, 16, 64] = cache.shape() else {
            bail!("Unexpected Alba cache shape in layer {layer}");
        };
        let offset = voice.tensor(&format!("{prefix}/offset"))?;
        let offset = i64::from_le_bytes(offset.data().try_into().context("Invalid Alba offset")?);
        let used = usize::try_from(offset)?;
        if cache.dtype() != Dtype::F32
            || used == 0
            || used > capacity
            || voice_len.is_some_and(|len| len != used)
        {
            bail!("Invalid Alba cache in layer {layer}");
        }
        voice_len = Some(used);
        let plane_bytes = capacity * 16 * 64 * 4;
        let tensor = |offset: usize| {
            let limit = offset + used * 16 * 64 * 4;
            let values = cache.data()[offset..limit]
                .as_chunks::<4>()
                .0
                .iter()
                .copied()
                .map(f32::from_le_bytes)
                .collect();
            Tensor::from_vec(values, (1, used, 16, 64), &xn::CPU)
        };
        layer_states.push(LayerAttentionState::FlowLm(StreamingMHAState {
            k_cache: tensor(0)?,
            v_cache: tensor(plane_bytes)?,
            current_end: used,
        }));
    }
    Ok((
        StreamingTransformerState { layer_states },
        voice_len.context("Empty Alba voice")?,
    ))
}
