import { invoke } from '@tauri-apps/api/core';
import type { SpeechProvider, SpeechSynthesisRequest } from './types';

export const POCKET_TTS_ENGINE = 'pocket-tts';
export const POCKET_TTS_VOICE = 'pocket-tts-alba';

export class PocketTTSProvider implements SpeechProvider {
  readonly id = POCKET_TTS_ENGINE;
  readonly label = 'Pocket TTS';
  readonly sameLanguageVoicesOnly = true;

  async init() {
    return invoke<boolean>('pocket_tts_available').catch(() => false);
  }

  async getAllVoices() {
    return (await this.init())
      ? [{ id: POCKET_TTS_VOICE, name: 'Alba', lang: 'en', literalName: true }]
      : [];
  }

  async synthesize({ text }: SpeechSynthesisRequest, signal: AbortSignal) {
    signal.throwIfAborted();
    const audio = await invoke<ArrayBuffer>('synthesize_pocket_tts', { text });
    signal.throwIfAborted();
    return { audio, boundaries: [] };
  }
}
