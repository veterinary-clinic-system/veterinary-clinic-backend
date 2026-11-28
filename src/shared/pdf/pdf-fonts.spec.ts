import { existsSync } from 'fs';
import {
  PDF_FONT_BOLD,
  PDF_FONT_REGULAR,
  createUnicodePdfDocument,
  getUnicodePdfFontPaths,
  normalizePdfInlineText,
  normalizePdfText,
  resolvePdfFontPath,
} from './pdf-fonts';
import { inspectPdfBuffer } from '../../../test/helpers/pdf-inspector';

function renderToBuffer(
  draw: (doc: ReturnType<typeof createUnicodePdfDocument>) => void,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = createUnicodePdfDocument({ margin: 50 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    draw(doc);
    doc.end();
  });
}

describe('pdf-fonts (Unicode TrueType Regular + Bold)', () => {
  it('resolves existing DejaVuSans Regular and Bold TrueType assets', () => {
    const paths = getUnicodePdfFontPaths();
    expect(paths.regular).toMatch(/DejaVuSans\.ttf$/);
    expect(paths.bold).toMatch(/DejaVuSans-Bold\.ttf$/);
    expect(existsSync(paths.regular)).toBe(true);
    expect(existsSync(paths.bold)).toBe(true);
  });

  it('throws an explicit error when a requested font asset is missing instead of falling back', () => {
    expect(() => resolvePdfFontPath('NonExistent-Vietnamese-Font.ttf')).toThrow(
      /Unicode TrueType font "NonExistent-Vietnamese-Font\.ttf" not found/,
    );
  });

  it('normalizes NFD Vietnamese text to NFC while preserving line breaks in multiline notes', () => {
    const nfd = 'Phòng khám thú y Quận 1\r\nĐơn thuốc uống sáng/tối'.normalize('NFD');
    expect(normalizePdfText(nfd)).toBe('Phòng khám thú y Quận 1\nĐơn thuốc uống sáng/tối');
    expect(normalizePdfInlineText(nfd)).toBe('Phòng khám thú y Quận 1 Đơn thuốc uống sáng/tối');
  });

  it('embeds TrueType CIDFont Regular + Bold with zero Helvetica across Vietnamese alphabet and multi-page output', async () => {
    const vnUpper =
      'AÀÁẢÃẠĂẰẮẲẴẶÂẦẤẨẪẬBCDĐEÈÉẺẼẸÊỀẾỂỄỆFGHIÌÍỈĨỊJKLMNOÒÓỎÕỌÔỒỐỔỖỘƠỜỚỞỠỢPQRSTUÙÚỦŨỤƯỪỨỬỮỰVWXYỲÝỶỸỴZ';
    const vnLower = vnUpper.toLowerCase();

    const buffer = await renderToBuffer((doc) => {
      doc.font(PDF_FONT_BOLD).fontSize(14).text('Phòng khám thú y Quận 1');
      doc.font(PDF_FONT_REGULAR).fontSize(10).text(vnUpper);
      doc.text(vnLower);
      doc.text('Ký hiệu: 38.5 °C · 2026-11-28 → 2026-12-05 · ×2 · 250.000 ₫');
      for (let i = 0; i < 65; i++) {
        doc.text(`Dòng ${i + 1}: Đơn thuốc uống sáng/tối — 12 Nguyễn Huệ`);
      }
    });

    const inspection = inspectPdfBuffer(buffer);
    expect(inspection.pageCount).toBeGreaterThanOrEqual(2);
    expect(inspection.hasHelvetica).toBe(false);
    expect(inspection.standardType1Fonts).toHaveLength(0);
    expect(inspection.embeddedTrueTypeFonts.some((f) => /DejaVuSans$/i.test(f.baseFont))).toBe(
      true,
    );
    expect(inspection.embeddedTrueTypeFonts.some((f) => /DejaVuSans-Bold$/i.test(f.baseFont))).toBe(
      true,
    );

    const flatText = inspection.text.replace(/\s+/g, ' ');
    const compactText = inspection.text.replace(/\s+/g, '');
    expect(flatText).toContain('Phòng khám thú y Quận 1');
    expect(compactText).toContain(vnUpper);
    expect(compactText).toContain(vnLower);
    expect(flatText).toContain('38.5 °C · 2026-11-28 → 2026-12-05 · ×2 · 250.000 ₫');
    expect(flatText).toContain('Dòng 65: Đơn thuốc uống sáng/tối — 12 Nguyễn Huệ');
  });
});
