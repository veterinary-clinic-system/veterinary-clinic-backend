import { existsSync } from 'fs';
import { join, resolve } from 'path';
import PDFDocument from 'pdfkit';

export const PDF_FONT_REGULAR = 'VetSans';
export const PDF_FONT_BOLD = 'VetSans-Bold';

const REGULAR_FONT_FILE = 'DejaVuSans.ttf';
const BOLD_FONT_FILE = 'DejaVuSans-Bold.ttf';

export interface PdfFontPaths {
  regular: string;
  bold: string;
}

export function resolvePdfFontPath(fileName: string): string {
  const candidates = [
    join(__dirname, 'fonts', fileName),
    resolve(__dirname, '..', '..', '..', 'src', 'shared', 'pdf', 'fonts', fileName),
    resolve(process.cwd(), 'dist', 'src', 'shared', 'pdf', 'fonts', fileName),
    resolve(process.cwd(), 'src', 'shared', 'pdf', 'fonts', fileName),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Unicode TrueType font "${fileName}" not found. Checked: ${candidates.join(', ')}`,
  );
}

export function getUnicodePdfFontPaths(): PdfFontPaths {
  return {
    regular: resolvePdfFontPath(REGULAR_FONT_FILE),
    bold: resolvePdfFontPath(BOLD_FONT_FILE),
  };
}

export function registerUnicodePdfFonts(
  doc: InstanceType<typeof PDFDocument>,
): InstanceType<typeof PDFDocument> {
  const { regular, bold } = getUnicodePdfFontPaths();
  doc.registerFont(PDF_FONT_REGULAR, regular);
  doc.registerFont(PDF_FONT_BOLD, bold);
  doc.font(PDF_FONT_REGULAR);
  return doc;
}

export function createUnicodePdfDocument(
  options: ConstructorParameters<typeof PDFDocument>[0] = {},
): InstanceType<typeof PDFDocument> {
  const { regular } = getUnicodePdfFontPaths();
  const doc = new PDFDocument({ ...options, font: regular });
  return registerUnicodePdfFonts(doc);
}

export function normalizePdfText(value?: string | null, fallback = ''): string {
  if (value === null || value === undefined) {
    return fallback;
  }

  const normalized = value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '')
    .normalize('NFC')
    .trim();

  return normalized || fallback;
}

export function normalizePdfInlineText(value?: string | null, fallback = ''): string {
  if (value === null || value === undefined) {
    return fallback;
  }

  const normalized = value
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .normalize('NFC')
    .trim();

  return normalized || fallback;
}
