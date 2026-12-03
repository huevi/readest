import { afterEach, describe, expect, it, vi } from 'vitest';
import { enablePdfLiveText } from '@/libs/pdfLiveText';

const prepare = () => {
  const doc = document.implementation.createHTMLDocument();
  doc.body.innerHTML =
    '<div id="canvas"><canvas style="width: 400px; height: 500px"></canvas></div><div class="textLayer"></div>';
  const textLayer = doc.querySelector('.textLayer')!;
  const onZoom = vi.fn(async (_options: { doc: Document; scale: number }) => {
    textLayer.insertAdjacentHTML('beforeend', '<div class="endOfContent"></div>');
  });
  const section = {
    load: async () => ({ src: 'blob:pdf', onZoom }),
  };
  const getPageThumbnail = vi.fn(async () => new Blob());
  const recognize = vi.fn(async () => [
    { text: 'A scanned line', x: 0.1, y: 0.75, width: 0.5, height: 0.04 },
  ]);
  enablePdfLiveText({ sections: [section], getPageThumbnail }, recognize);
  return { doc, textLayer, section, getPageThumbnail, recognize };
};

describe('PDF Live Text', () => {
  afterEach(() => vi.restoreAllMocks());

  it('adds selectable text aligned to the page and keeps it across redraws', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const { doc, section, textLayer, getPageThumbnail, recognize } = prepare();
    const page = await section.load();
    await page.onZoom({ doc, scale: 1 });

    await vi.waitFor(() => expect(textLayer.textContent).toBe('A scanned line'));
    const span = textLayer.querySelector('span');
    expect(span?.textContent).toBe('A scanned line');
    if (!span) throw new Error('Missing recognized text');
    expect(span.style.left).toBe('10%');
    expect(Number.parseFloat(span.style.top)).toBeCloseTo(21);
    expect(span.style.fontSize).toBe('20px');
    const range = doc.createRange();
    range.selectNodeContents(span);
    expect(range.toString()).toBe('A scanned line');

    textLayer.replaceChildren();
    doc.querySelector('canvas')!.style.height = '1000px';
    await page.onZoom({ doc, scale: 2 });
    expect(textLayer.querySelector('span')?.style.fontSize).toBe('40px');
    expect(getPageThumbnail).toHaveBeenCalledTimes(1);
    expect(recognize).toHaveBeenCalledTimes(1);
  });

  it('exposes the page while recognition is pending', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const { doc, section, textLayer, recognize } = prepare();
    let finish!: (lines: Awaited<ReturnType<typeof recognize>>) => void;
    recognize.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const page = await section.load();
    let rendered = false;
    void page.onZoom({ doc, scale: 1 }).then(() => {
      rendered = true;
    });
    await vi.waitFor(() => expect(rendered).toBe(true), { timeout: 250 });
    expect(textLayer.querySelector('span')).toBeNull();
    finish([{ text: 'Ready', x: 0.1, y: 0.75, width: 0.5, height: 0.04 }]);
    await vi.waitFor(() => expect(textLayer.textContent).toBe('Ready'));
  });

  it('uses the PDF text as-is when a page already has selectable text', async () => {
    const { doc, section, textLayer, getPageThumbnail } = prepare();
    textLayer.innerHTML = '<span>Embedded PDF text</span>';
    await (await section.load()).onZoom({ doc, scale: 1 });
    expect(textLayer.textContent).toBe('Embedded PDF text');
    expect(getPageThumbnail).not.toHaveBeenCalled();
  });
});
