import { invoke } from '@tauri-apps/api/core';

interface RecognizedLine {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PdfRenderOptions {
  doc: Document | null;
  scale: number;
  pageColors?: { foreground?: string; background?: string };
}

interface PdfSection {
  load(): Promise<{ src: string; data?: string; onZoom(options: PdfRenderOptions): Promise<void> }>;
}

interface PdfBook {
  sections: PdfSection[];
  getPageThumbnail(index: number, maxSize: number): Promise<Blob | null>;
}

export const PDF_LIVE_TEXT_READY = 'pdf-live-text-ready';

const OCR_IMAGE_EDGE = 2200;
const MAX_CACHED_PAGES = 32;

const recognizePage = async (image: Blob) => {
  // Base64 works over both Tauri IPC transports in WKWebView.
  const imageBase64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]!);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(image);
  });
  return invoke<RecognizedLine[]>('recognize_pdf_image', { imageBase64 });
};

const insertText = (
  doc: Document,
  layer: HTMLElement,
  end: Element,
  canvas: HTMLCanvasElement,
  lines: RecognizedLine[],
) => {
  const width = Number.parseFloat(canvas.style.width);
  const height = Number.parseFloat(canvas.style.height);
  if (!(width > 0 && height > 0)) return;

  // Vision coordinates describe the rendered (already rotated) bitmap.
  layer.style.width = canvas.style.width;
  layer.style.height = canvas.style.height;
  layer.removeAttribute('data-main-rotation');
  const fragment = doc.createDocumentFragment();
  const metrics = doc.createElement('canvas').getContext('2d');
  for (const line of lines) {
    const span = doc.createElement('span');
    const br = doc.createElement('br');
    const top = `${(1 - line.y - line.height) * 100}%`;
    const fontSize = `${line.height * height}px`;
    span.dir = 'auto';
    span.textContent = line.text;
    span.style.left = `${line.x * 100}%`;
    span.style.top = top;
    span.style.font = `${fontSize}/1 sans-serif`;
    if (metrics) {
      metrics.font = `${fontSize} sans-serif`;
      const advance = metrics.measureText(line.text).width;
      if (advance > 0) span.style.transform = `scaleX(${(line.width * width) / advance})`;
    }
    br.setAttribute('role', 'presentation');
    br.style.top = top;
    br.style.left = `${(line.x + line.width) * 100}%`;
    fragment.append(span, br);
  }
  end.before(fragment);
};

// Use the fixed-layout renderer's onZoom hook to follow the PDF.js layer as
// it is rebuilt. Let the page open while Vision is still recognizing text.
export const enablePdfLiveText = (book: PdfBook, recognize = recognizePage) => {
  const cache = new Map<number, Promise<RecognizedLine[]>>();

  const recognizeSection = (index: number) => {
    const result =
      cache.get(index) ??
      (async () => {
        const image = await book.getPageThumbnail(index, OCR_IMAGE_EDGE);
        return image ? await recognize(image) : [];
      })();
    cache.delete(index);
    cache.set(index, result);
    if (cache.size > MAX_CACHED_PAGES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    return result;
  };

  for (const [index, section] of book.sections.entries()) {
    const { load } = section;
    section.load = async () => {
      const page = await load();
      return {
        ...page,
        onZoom: async (options) => {
          await page.onZoom(options);
          const { doc } = options;
          const layer = doc?.querySelector<HTMLElement>('.textLayer');
          const end = layer?.querySelector('.endOfContent');
          const canvas = doc?.querySelector<HTMLCanvasElement>('#canvas > canvas');
          if (!doc || !layer || !end || !canvas || layer.textContent?.trim()) return;

          const result = recognizeSection(index);
          void result
            .then((lines) => {
              // A new render can replace the text layer while OCR is running.
              if (lines.length && end.parentNode === layer && !layer.textContent?.trim()) {
                insertText(doc, layer, end, canvas, lines);
                doc.dispatchEvent(new Event(PDF_LIVE_TEXT_READY));
              }
            })
            .catch((error: unknown) => {
              if (cache.get(index) === result) cache.delete(index);
              console.warn('PDF Live Text could not recognize the page', error);
            });
        },
      };
    };
  }
};
