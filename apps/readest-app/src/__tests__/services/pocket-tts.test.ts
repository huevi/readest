import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { PocketTTSProvider, POCKET_TTS_VOICE } from '@/services/tts/providers/pocket';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

describe('Pocket TTS', () => {
  const provider = new PocketTTSProvider();

  beforeEach(() => vi.resetAllMocks());

  it('offers Alba when the model is installed', async () => {
    vi.mocked(invoke).mockResolvedValue(true);
    expect(await provider.init()).toBe(true);
    expect(await provider.getAllVoices()).toEqual([
      expect.objectContaining({ id: POCKET_TTS_VOICE, name: 'Alba', lang: 'en' }),
    ]);
  });

  it('hides Alba when the model is unavailable', async () => {
    vi.mocked(invoke).mockRejectedValue(new Error('Model unavailable'));
    expect(await provider.getAllVoices()).toEqual([]);
  });

  it('passes text to local synthesis and returns the WAV bytes', async () => {
    const audio = new Uint8Array([82, 73, 70, 70]).buffer;
    vi.mocked(invoke).mockResolvedValue(audio);
    const request = { text: 'Hello.', lang: 'en', voice: POCKET_TTS_VOICE, pitch: 1 };
    await expect(provider.synthesize(request, new AbortController().signal)).resolves.toEqual({
      audio,
      boundaries: [],
    });
    expect(invoke).toHaveBeenCalledWith('synthesize_pocket_tts', { text: 'Hello.' });
  });
});
