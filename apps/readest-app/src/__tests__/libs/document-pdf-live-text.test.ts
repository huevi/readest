import { describe, expect, it, vi } from 'vitest';
import { isTauri } from '@tauri-apps/api/core';
import { type as osType } from '@tauri-apps/plugin-os';
import { DocumentLoader } from '@/libs/document';
import { enablePdfLiveText } from '@/libs/pdfLiveText';

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  isTauri: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-os', () => ({ type: vi.fn() }));
vi.mock('@/libs/pdfLiveText', () => ({ enablePdfLiveText: vi.fn() }));

const pdf = { sections: [], metadata: {} };
vi.mock('foliate-js/pdf.js', () => ({ makePDF: async () => pdf }));

describe('DocumentLoader PDF Live Text', () => {
  it.each([
    { native: true, os: 'ios', enabled: true },
    { native: true, os: 'macos', enabled: true },
    { native: true, os: 'android', enabled: false },
    { native: false, os: 'macos', enabled: false },
  ] as const)('sets up OCR for native=$native, os=$os', async ({ native, os, enabled }) => {
    vi.mocked(isTauri).mockReturnValue(native);
    vi.mocked(osType).mockReturnValue(os);
    vi.mocked(enablePdfLiveText).mockClear();

    const file = new File(['%PDF-'], 'scan.pdf', { type: 'application/pdf' });
    await expect(new DocumentLoader(file).open()).resolves.toMatchObject({ format: 'PDF' });
    if (enabled) {
      expect(enablePdfLiveText).toHaveBeenCalledExactlyOnceWith(pdf);
    } else {
      expect(enablePdfLiveText).not.toHaveBeenCalled();
    }
  });
});
