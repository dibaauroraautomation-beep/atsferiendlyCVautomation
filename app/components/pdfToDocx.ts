/* eslint-disable @typescript-eslint/no-explicit-any */
/*
  pdfToDocx.ts  (put it in: app/components/pdfToDocx.ts)

  Turns a text-based PDF (like your ATS CV) into an editable Word file (.docx), in the browser.
  It keeps: the big centred name, uppercase section headings with a line, bold text, bullet points,
  wrapped paragraphs (re-joined into one paragraph) and right-aligned dates.

  It loads two small libraries from a CDN the first time it is used (no npm install needed):
    - pdf.js  (reads the PDF text with its position and font)
    - docx    (writes the Word file)
  A scanned PDF (a picture with no real text) cannot be converted.
*/

const PDFJS_VERSION = "3.11.174";
const DOCX_VERSION = "8.5.0";
const PDFJS_URL = `https://unpkg.com/pdfjs-dist@${PDFJS_VERSION}/build/pdf.min.js`;
const PDFJS_WORKER_URL = `https://unpkg.com/pdfjs-dist@${PDFJS_VERSION}/build/pdf.worker.min.js`;
const DOCX_URL = `https://unpkg.com/docx@${DOCX_VERSION}/build/index.umd.js`;

const FONT = "Arial";
const BULLET_RE = /^\s*(?:[•●▪◦▫■□‣∙·]|[-–—*](?=\s))/;

/* ------------------------------------------------------------------ */
/* Loading the libraries                                               */
/* ------------------------------------------------------------------ */
function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[data-src="${src}"]`) as HTMLScriptElement | null;
    if (existing) {
      if (existing.dataset.loaded === "1") return resolve();
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () => reject(new Error("Could not load the converter.")));
      return;
    }
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.dataset.src = src;
    s.onload = () => {
      s.dataset.loaded = "1";
      resolve();
    };
    s.onerror = () => {
      s.remove();
      reject(new Error("Could not load the converter. Check your internet connection and try again."));
    };
    document.head.appendChild(s);
  });
}

async function loadLibs(): Promise<{ pdfjs: any; docx: any }> {
  const w = window as any;
  if (!w.pdfjsLib) await loadScript(PDFJS_URL);
  if (!w.docx) await loadScript(DOCX_URL);
  if (!w.pdfjsLib || !w.docx) throw new Error("Could not load the converter.");
  w.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
  return { pdfjs: w.pdfjsLib, docx: w.docx };
}

async function fetchPdfBytes(url: string): Promise<Uint8Array> {
  let res: Response;
  try {
    res = await fetch(url);
  } catch {
    throw new Error(
      "The PDF could not be read for conversion because its host blocks it (CORS). Use the PDF button, or allow this website on the file host.",
    );
  }
  if (!res.ok) throw new Error(`The PDF could not be read for conversion (error ${res.status}).`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const head = String.fromCharCode(...bytes.slice(0, 5));
  if (!head.startsWith("%PDF")) throw new Error("The file is not a PDF, so it cannot be converted.");
  return bytes;
}

/* ------------------------------------------------------------------ */
/* Reading the PDF: text -> lines (with font size, bold, position)     */
/* ------------------------------------------------------------------ */
type Seg = { text: string; bold: boolean; italic: boolean };
type Line = {
  page: number;
  y: number;
  x0: number;
  x1: number;
  size: number;
  segs: Seg[];
  hasTab: boolean;
};

const textOf = (segs: Seg[]) => segs.map((s) => s.text).join("");

async function extractLines(pdf: any): Promise<{ lines: Line[]; pageW: number; pageH: number }> {
  const lines: Line[] = [];
  let pageW = 595;
  let pageH = 842;

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    if (p === 1) {
      pageW = vp.width;
      pageH = vp.height;
    }
    const content = await page.getTextContent();
    try {
      await page.getOperatorList(); // makes pdf.js load the fonts, so the real font names (…-Bold) are known
    } catch {
      /* bold / italic stay unknown */
    }

    const styleCache = new Map<string, { bold: boolean; italic: boolean }>();
    const styleOf = (fontName: string) => {
      const cached = styleCache.get(fontName);
      if (cached) return cached;
      let real = "";
      try {
        if (page.commonObjs.has(fontName)) real = page.commonObjs.get(fontName)?.name ?? "";
      } catch {
        /* not loaded */
      }
      const label = `${real} ${content.styles?.[fontName]?.fontFamily ?? ""}`;
      const st = { bold: /bold|black|heavy|semibold|demi/i.test(label), italic: /italic|oblique/i.test(label) };
      styleCache.set(fontName, st);
      return st;
    };

    type Item = { str: string; x: number; y: number; w: number; size: number; bold: boolean; italic: boolean };
    const items: Item[] = (content.items as any[])
      // blank items are skipped: pdf.js adds them between words and they would hide the big gap before right-aligned dates
      .filter((it) => typeof it.str === "string" && it.str.trim() !== "")
      .map((it) => {
        const tr = it.transform as number[];
        return {
          str: it.str as string,
          x: tr[4],
          y: tr[5],
          w: it.width as number,
          size: Math.hypot(tr[0], tr[1]) || (it.height as number) || 10,
          ...styleOf(it.fontName),
        };
      })
      .sort((a, b) => b.y - a.y || a.x - b.x);

    // group the pieces of text that sit on the same baseline into lines
    const groups: { y: number; size: number; items: Item[] }[] = [];
    for (const it of items) {
      let g: (typeof groups)[number] | undefined;
      for (let k = groups.length - 1; k >= 0 && k >= groups.length - 3; k--) {
        if (Math.abs(groups[k].y - it.y) <= Math.max(2, Math.min(groups[k].size, it.size) * 0.35)) {
          g = groups[k];
          break;
        }
      }
      if (g) {
        g.items.push(it);
        g.size = Math.max(g.size, it.size);
      } else {
        groups.push({ y: it.y, size: it.size, items: [it] });
      }
    }

    for (const g of groups) {
      g.items.sort((a, b) => a.x - b.x);
      const segs: Seg[] = [];
      let hasTab = false;
      let prevEnd: number | null = null;
      let prevStr = "";
      for (const it of g.items) {
        let text = it.str;
        if (prevEnd !== null) {
          const gap = it.x - prevEnd;
          if (gap > it.size * 2 && it.x > vp.width * 0.4) {
            text = "\t" + text.trimStart(); // a big gap: the text on the right (e.g. dates) gets a right tab
            hasTab = true;
          } else if (gap > it.size * 0.15 && !/^\s/.test(text) && !/\s$/.test(prevStr)) {
            text = " " + text;
          }
        }
        const last = segs[segs.length - 1];
        if (last && last.bold === it.bold && last.italic === it.italic) last.text += text;
        else segs.push({ text, bold: it.bold, italic: it.italic });
        prevEnd = it.x + it.w;
        prevStr = it.str;
      }
      const first = g.items[0];
      const lastItem = g.items[g.items.length - 1];
      lines.push({
        page: p - 1,
        y: g.y,
        x0: first.x,
        x1: lastItem.x + lastItem.w,
        size: g.size,
        segs,
        hasTab,
      });
    }
  }
  return { lines, pageW, pageH };
}

/* ------------------------------------------------------------------ */
/* Lines -> paragraphs -> Word document                                */
/* ------------------------------------------------------------------ */
type Para = {
  kind: "name" | "heading" | "bullet" | "body";
  center: boolean;
  segs: Seg[];
  size: number;
  beforePt: number;
  hasTab: boolean;
  lastLine: Line;
};

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export async function buildDocument(pdfjs: any, docx: any, bytes: Uint8Array): Promise<any> {
  const pdf = await pdfjs.getDocument({ data: bytes }).promise;
  const { lines, pageW, pageH } = await extractLines(pdf);

  const withText = lines.filter((l) => textOf(l.segs).trim());
  if (withText.length === 0) {
    throw new Error("This PDF has no selectable text (it may be a scanned image), so it cannot be converted to Word.");
  }

  // body text size = the size used by most characters
  const chars = new Map<number, number>();
  withText.forEach((l) => {
    const k = Math.round(l.size * 2) / 2;
    chars.set(k, (chars.get(k) ?? 0) + textOf(l.segs).length);
  });
  const bodySize = [...chars.entries()].sort((a, b) => b[1] - a[1])[0][0];

  const minX0 = Math.min(...withText.map((l) => l.x0));
  const maxX1 = Math.max(...withText.map((l) => l.x1));
  const leftPt = clamp(minX0, 36, 100);
  const rightPt = clamp(pageW - maxX1, 36, 100);
  const textWidthTwips = Math.round((pageW - leftPt - rightPt) * 20);

  const paras: Para[] = [];
  let prevLine: Line | null = null;

  for (const line of withText) {
    const text = textOf(line.segs).trim();
    const sameFlow = !!prevLine && prevLine.page === line.page;
    const gap = sameFlow && prevLine ? prevLine.y - line.y : 0;
    const center =
      line.x0 > minX0 + 15 && Math.abs((line.x0 + line.x1) / 2 - pageW / 2) <= 12 && line.x1 - line.x0 < pageW * 0.85;
    const isBullet = BULLET_RE.test(text);
    const letters = text.replace(/[^A-Za-z]/g, "");
    const isUpper = letters.length >= 3 && text === text.toUpperCase();
    const allBold = line.segs.every((s) => s.bold || !s.text.trim());

    let kind: Para["kind"] = "body";
    if (line.page === 0 && line.size >= bodySize * 1.45) kind = "name";
    else if (
      !line.hasTab &&
      !isBullet &&
      text.length <= 60 &&
      ((isUpper && line.size >= bodySize * 0.95) || (allBold && line.size >= bodySize * 1.08 && text.length <= 40))
    )
      kind = "heading";
    else if (isBullet) kind = "bullet";

    // a wrapped line: join it to the paragraph above
    const prev = paras[paras.length - 1];
    if (
      prev &&
      prevLine &&
      sameFlow &&
      kind === "body" &&
      (prev.kind === "body" || prev.kind === "bullet") &&
      !prev.center &&
      !center &&
      !prev.hasTab &&
      !line.hasTab &&
      gap > 0 &&
      gap <= line.size * 1.6 &&
      prevLine.x1 >= maxX1 - prevLine.size * 6 &&
      (prev.kind === "bullet" ? line.x0 >= prevLine.x0 : Math.abs(line.x0 - prevLine.x0) <= 4)
    ) {
      prev.segs.push({ text: " ", bold: false, italic: false }, ...line.segs.map((s) => ({ ...s })));
      prev.lastLine = line;
      prevLine = line;
      continue;
    }

    const segs = line.segs.map((s) => ({ ...s }));
    if (kind === "bullet") {
      while (segs.length) {
        segs[0].text = segs[0].text.replace(BULLET_RE, "").replace(/^\s+/, "");
        if (segs[0].text) break;
        segs.shift();
      }
    }

    let before = sameFlow ? clamp(gap - line.size * 1.2, 0, 20) : 0;
    if (kind === "heading") before = Math.max(before, 8);

    paras.push({
      kind,
      center: kind === "name" || center,
      segs,
      size: line.size,
      beforePt: before,
      hasTab: line.hasTab,
      lastLine: line,
    });
    prevLine = line;
  }

  /* ---- build the Word file ---- */
  const D = docx;
  const toRuns = (segs: Seg[], size: number, forceBold: boolean) => {
    const runs: any[] = [];
    const half = clamp(Math.round(size * 2), 16, 64);
    const list = segs.map((s) => ({ ...s }));
    if (list.length) list[0].text = list[0].text.replace(/^\s+/, "");
    if (list.length) list[list.length - 1].text = list[list.length - 1].text.replace(/\s+$/, "");
    for (const s of list) {
      s.text.split("\t").forEach((part, i) => {
        if (i > 0) runs.push(new D.TextRun({ children: [new D.Tab()], size: half, font: FONT }));
        if (part) runs.push(new D.TextRun({ text: part, bold: forceBold || s.bold, italics: s.italic, size: half, font: FONT }));
      });
    }
    return runs;
  };

  const children = paras
    .filter((p) => textOf(p.segs).trim())
    .map(
      (p) =>
        new D.Paragraph({
          children: toRuns(p.segs, p.size, p.kind === "name" || p.kind === "heading"),
          alignment: p.center ? D.AlignmentType.CENTER : D.AlignmentType.LEFT,
          spacing: {
            before: Math.round(p.beforePt * 20),
            after: p.kind === "heading" ? 60 : p.kind === "name" ? 40 : 0,
            line: 264,
          },
          tabStops: p.hasTab ? [{ type: D.TabStopType.RIGHT, position: textWidthTwips }] : undefined,
          bullet: p.kind === "bullet" ? { level: 0 } : undefined,
          border:
            p.kind === "heading"
              ? { bottom: { style: D.BorderStyle.SINGLE, size: 8, color: "000000", space: 1 } }
              : undefined,
        }),
    );

  return new D.Document({
    creator: "CareerAI",
    title: "ATS CV",
    styles: { default: { document: { run: { font: FONT } } } },
    sections: [
      {
        properties: {
          page: {
            size: { width: Math.round(pageW * 20), height: Math.round(pageH * 20) },
            margin: {
              top: 720,
              bottom: 720,
              left: Math.round(leftPt * 20),
              right: Math.round(rightPt * 20),
            },
          },
        },
        children,
      },
    ],
  });
}

/* ------------------------------------------------------------------ */
/* Public function                                                     */
/* ------------------------------------------------------------------ */
/** Download the PDF at `pdfUrl`, convert it, and return the Word file as a Blob. */
export async function convertPdfToDocx(pdfUrl: string): Promise<Blob> {
  const bytes = await fetchPdfBytes(pdfUrl);
  const { pdfjs, docx } = await loadLibs();
  const doc = await buildDocument(pdfjs, docx, bytes);
  return docx.Packer.toBlob(doc);
}