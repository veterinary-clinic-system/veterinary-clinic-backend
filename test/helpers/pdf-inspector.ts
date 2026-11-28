import { inflateSync } from 'zlib';

export interface PdfFontInfo {
  objectId: number;
  subtype: string;
  baseFont: string;
  encoding?: string;
  descendantSubtype?: string;
  hasFontFile2: boolean;
  fontFile2Bytes: number;
  hasToUnicode: boolean;
}

export interface PdfInspectionResult {
  pageCount: number;
  fonts: PdfFontInfo[];
  embeddedTrueTypeFonts: PdfFontInfo[];
  standardType1Fonts: PdfFontInfo[];
  hasHelvetica: boolean;
  lines: string[];
  text: string;
}

interface ParsedPdfObject {
  id: number;
  dict: string;
  stream?: Buffer;
}

function parsePdfObjects(pdfBuffer: Buffer): Map<number, ParsedPdfObject> {
  const raw = pdfBuffer.toString('latin1');
  const objects = new Map<number, ParsedPdfObject>();
  const objHeaderRegex = /(\d+)\s+0\s+obj\b/g;

  let match: RegExpExecArray | null;
  while ((match = objHeaderRegex.exec(raw)) !== null) {
    const id = Number(match[1]);
    const bodyStart = match.index + match[0].length;
    const endObjIdx = raw.indexOf('endobj', bodyStart);
    if (endObjIdx === -1) {
      break;
    }

    const body = raw.slice(bodyStart, endObjIdx);
    const streamRelIdx = body.search(/\bstream\r?\n/);

    if (streamRelIdx === -1) {
      objects.set(id, { id, dict: body.trim() });
      continue;
    }

    const dict = body.slice(0, streamRelIdx).trim();
    const streamKeywordIdx = bodyStart + streamRelIdx;
    let dataStart = streamKeywordIdx + 'stream'.length;
    if (pdfBuffer[dataStart] === 0x0d && pdfBuffer[dataStart + 1] === 0x0a) {
      dataStart += 2;
    } else if (pdfBuffer[dataStart] === 0x0a) {
      dataStart += 1;
    }

    const endStreamIdx = raw.indexOf('endstream', dataStart);
    let dataEnd = endStreamIdx !== -1 && endStreamIdx < endObjIdx ? endStreamIdx : endObjIdx;
    while (
      dataEnd > dataStart &&
      (pdfBuffer[dataEnd - 1] === 0x0a || pdfBuffer[dataEnd - 1] === 0x0d)
    ) {
      dataEnd -= 1;
    }

    const rawStream = pdfBuffer.subarray(dataStart, dataEnd);
    const isFlate = /\/FlateDecode\b/.test(dict);
    const stream = isFlate ? inflateSync(rawStream) : rawStream;
    objects.set(id, { id, dict, stream });
  }

  return objects;
}

function decodeUtf16BeHex(hex: string): string {
  const padded = hex.length % 2 === 0 ? hex : `0${hex}`;
  const bytes = Buffer.from(padded, 'hex');
  if (bytes.length === 1) {
    return String.fromCodePoint(bytes[0]);
  }
  const codeUnits: number[] = [];
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    codeUnits.push((bytes[i] << 8) | bytes[i + 1]);
  }
  return String.fromCharCode(...codeUnits);
}

function parseToUnicodeCMap(cmapText: string): Map<number, string> {
  const map = new Map<number, string>();

  const bfCharBlockRegex = /beginbfchar([\s\S]*?)endbfchar/g;
  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = bfCharBlockRegex.exec(cmapText)) !== null) {
    const entryRegex = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g;
    let entryMatch: RegExpExecArray | null;
    while ((entryMatch = entryRegex.exec(blockMatch[1])) !== null) {
      map.set(parseInt(entryMatch[1], 16), decodeUtf16BeHex(entryMatch[2]));
    }
  }

  const bfRangeBlockRegex = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((blockMatch = bfRangeBlockRegex.exec(cmapText)) !== null) {
    const block = blockMatch[1];
    const rangeRegex = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:\[([\s\S]*?)\]|<([0-9a-fA-F]+)>)/g;
    let rangeMatch: RegExpExecArray | null;
    while ((rangeMatch = rangeRegex.exec(block)) !== null) {
      const startCode = parseInt(rangeMatch[1], 16);
      const endCode = parseInt(rangeMatch[2], 16);

      if (rangeMatch[3] !== undefined) {
        const dstHexes = [...rangeMatch[3].matchAll(/<([0-9a-fA-F]+)>/g)].map((m) => m[1]);
        for (let offset = 0; offset <= endCode - startCode && offset < dstHexes.length; offset++) {
          map.set(startCode + offset, decodeUtf16BeHex(dstHexes[offset]));
        }
      } else if (rangeMatch[4] !== undefined) {
        let targetCode = parseInt(rangeMatch[4], 16);
        for (let code = startCode; code <= endCode; code++) {
          map.set(code, String.fromCodePoint(targetCode));
          targetCode += 1;
        }
      }
    }
  }

  return map;
}

function unescapePdfLiteral(literal: string): string {
  let out = '';
  for (let i = 0; i < literal.length; i++) {
    const ch = literal[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = literal[++i];
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (next === '(' || next === ')' || next === '\\') out += next;
    else if (next && /[0-7]/.test(next)) {
      let oct = next;
      if (literal[i + 1] && /[0-7]/.test(literal[i + 1])) oct += literal[++i];
      if (literal[i + 1] && /[0-7]/.test(literal[i + 1])) oct += literal[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else if (next !== undefined) {
      out += next;
    }
  }
  return out;
}

function decodeHexStringWithCMap(hex: string, cmap?: Map<number, string>): string {
  const clean = hex.replace(/\s+/g, '');
  if (!cmap || cmap.size === 0) {
    return Buffer.from(clean, 'hex').toString('latin1');
  }
  let out = '';
  for (let i = 0; i + 3 < clean.length; i += 4) {
    const code = parseInt(clean.slice(i, i + 4), 16);
    out += cmap.get(code) ?? '';
  }
  return out;
}

function collectOrderedPageIds(objects: Map<number, ParsedPdfObject>): number[] {
  const catalog = [...objects.values()].find((obj) => /\/Type\s*\/Catalog\b/.test(obj.dict));
  const rootPagesRef = catalog?.dict.match(/\/Pages\s+(\d+)\s+0\s+R/)?.[1];
  if (!rootPagesRef) {
    return [...objects.values()]
      .filter((obj) => /\/Type\s*\/Page\b(?!s)/.test(obj.dict))
      .map((obj) => obj.id);
  }

  const ordered: number[] = [];
  const visit = (nodeId: number) => {
    const node = objects.get(nodeId);
    if (!node) return;
    if (/\/Type\s*\/Page\b(?!s)/.test(node.dict)) {
      ordered.push(nodeId);
      return;
    }
    const kidsBlock = node.dict.match(/\/Kids\s*\[([\s\S]*?)\]/)?.[1];
    if (!kidsBlock) return;
    for (const ref of kidsBlock.matchAll(/(\d+)\s+0\s+R/g)) {
      visit(Number(ref[1]));
    }
  };

  visit(Number(rootPagesRef));
  return ordered;
}

function extractPageFontMap(
  pageDict: string,
  objects: Map<number, ParsedPdfObject>,
): Map<string, number> {
  const fontMap = new Map<string, number>();

  let resourcesText = pageDict;
  const resourcesRef = pageDict.match(/\/Resources\s+(\d+)\s+0\s+R/)?.[1];
  if (resourcesRef) {
    resourcesText = objects.get(Number(resourcesRef))?.dict ?? '';
  }

  let fontDictText = '';
  const fontRef = resourcesText.match(/\/Font\s+(\d+)\s+0\s+R/)?.[1];
  if (fontRef) {
    fontDictText = objects.get(Number(fontRef))?.dict ?? '';
  } else {
    fontDictText = resourcesText.match(/\/Font\s*<<([\s\S]*?)>>/)?.[1] ?? '';
  }

  for (const match of fontDictText.matchAll(/\/([A-Za-z0-9_+-]+)\s+(\d+)\s+0\s+R/g)) {
    fontMap.set(match[1], Number(match[2]));
  }

  return fontMap;
}

function extractLinesFromContentStream(
  content: string,
  pageFonts: Map<string, number>,
  fontCMaps: Map<number, Map<number, string>>,
): string[] {
  const lines: string[] = [];
  const btBlockRegex = /\bBT\b([\s\S]*?)\bET\b/g;
  let currentFontName = '';

  let btMatch: RegExpExecArray | null;
  while ((btMatch = btBlockRegex.exec(content)) !== null) {
    const block = btMatch[1];
    let currentLine = '';

    const opRegex =
      /\/([A-Za-z0-9_+-]+)\s+[\d.-]+\s+Tf|\[((?:[^\]\\]|\\[\s\S])*?)\]\s*TJ|<([0-9a-fA-F\s]+)>\s*Tj|\(((?:[^()\\]|\\[\s\S])*?)\)\s*Tj/g;

    let opMatch: RegExpExecArray | null;
    while ((opMatch = opRegex.exec(block)) !== null) {
      if (opMatch[1] !== undefined) {
        currentFontName = opMatch[1];
        continue;
      }

      const fontObjId = pageFonts.get(currentFontName);
      const cmap = fontObjId !== undefined ? fontCMaps.get(fontObjId) : undefined;

      if (opMatch[2] !== undefined) {
        const arrayContent = opMatch[2];
        const tokenRegex = /<([0-9a-fA-F\s]+)>|\(((?:[^()\\]|\\[\s\S])*?)\)/g;
        let tokenMatch: RegExpExecArray | null;
        while ((tokenMatch = tokenRegex.exec(arrayContent)) !== null) {
          if (tokenMatch[1] !== undefined) {
            currentLine += decodeHexStringWithCMap(tokenMatch[1], cmap);
          } else if (tokenMatch[2] !== undefined) {
            currentLine += unescapePdfLiteral(tokenMatch[2]);
          }
        }
      } else if (opMatch[3] !== undefined) {
        currentLine += decodeHexStringWithCMap(opMatch[3], cmap);
      } else if (opMatch[4] !== undefined) {
        currentLine += unescapePdfLiteral(opMatch[4]);
      }
    }

    if (currentLine.length > 0) {
      lines.push(currentLine);
    }
  }

  return lines;
}

export function inspectPdfBuffer(pdfBuffer: Buffer): PdfInspectionResult {
  if (!pdfBuffer.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    throw new Error('Buffer is not a valid PDF document (missing %PDF- header)');
  }

  const objects = parsePdfObjects(pdfBuffer);
  const fonts: PdfFontInfo[] = [];
  const fontCMaps = new Map<number, Map<number, string>>();

  for (const obj of objects.values()) {
    if (!/\/Type\s*\/Font\b/.test(obj.dict)) {
      continue;
    }

    const subtype = obj.dict.match(/\/Subtype\s*\/([^\s/[\]<>()]+)/)?.[1] ?? '';
    if (subtype === 'CIDFontType2' || subtype === 'CIDFontType0') {
      continue;
    }

    const baseFont = obj.dict.match(/\/BaseFont\s*\/([^\s/[\]<>()]+)/)?.[1] ?? '';
    const encoding = obj.dict.match(/\/Encoding\s*\/([^\s/[\]<>()]+)/)?.[1];

    let descendantSubtype: string | undefined;
    let hasFontFile2 = false;
    let fontFile2Bytes = 0;

    const descendantRef = obj.dict.match(/\/DescendantFonts\s*\[\s*(\d+)\s+0\s+R/)?.[1];
    if (descendantRef) {
      const descendant = objects.get(Number(descendantRef));
      descendantSubtype = descendant?.dict.match(/\/Subtype\s*\/([^\s/[\]<>()]+)/)?.[1];
      const descriptorRef = descendant?.dict.match(/\/FontDescriptor\s+(\d+)\s+0\s+R/)?.[1];
      if (descriptorRef) {
        const descriptor = objects.get(Number(descriptorRef));
        const fontFile2Ref = descriptor?.dict.match(/\/FontFile2\s+(\d+)\s+0\s+R/)?.[1];
        if (fontFile2Ref) {
          const fontFile2 = objects.get(Number(fontFile2Ref));
          fontFile2Bytes = fontFile2?.stream?.length ?? 0;
          hasFontFile2 = fontFile2Bytes > 0;
        }
      }
    }

    let hasToUnicode = false;
    const toUnicodeRef = obj.dict.match(/\/ToUnicode\s+(\d+)\s+0\s+R/)?.[1];
    if (toUnicodeRef) {
      const cmapObj = objects.get(Number(toUnicodeRef));
      if (cmapObj?.stream) {
        const cmap = parseToUnicodeCMap(cmapObj.stream.toString('latin1'));
        if (cmap.size > 0) {
          hasToUnicode = true;
          fontCMaps.set(obj.id, cmap);
        }
      }
    }

    fonts.push({
      objectId: obj.id,
      subtype,
      baseFont,
      encoding,
      descendantSubtype,
      hasFontFile2,
      fontFile2Bytes,
      hasToUnicode,
    });
  }

  const pageIds = collectOrderedPageIds(objects);
  const lines: string[] = [];

  for (const pageId of pageIds) {
    const pageObj = objects.get(pageId);
    if (!pageObj) continue;

    const pageFonts = extractPageFontMap(pageObj.dict, objects);
    const contentIds: number[] = [];

    const singleContentRef = pageObj.dict.match(/\/Contents\s+(\d+)\s+0\s+R/)?.[1];
    if (singleContentRef) {
      contentIds.push(Number(singleContentRef));
    } else {
      const contentArray = pageObj.dict.match(/\/Contents\s*\[([\s\S]*?)\]/)?.[1];
      if (contentArray) {
        for (const ref of contentArray.matchAll(/(\d+)\s+0\s+R/g)) {
          contentIds.push(Number(ref[1]));
        }
      }
    }

    for (const contentId of contentIds) {
      const contentObj = objects.get(contentId);
      if (!contentObj?.stream) continue;
      lines.push(
        ...extractLinesFromContentStream(
          contentObj.stream.toString('latin1'),
          pageFonts,
          fontCMaps,
        ),
      );
    }
  }

  const embeddedTrueTypeFonts = fonts.filter(
    (font) =>
      font.subtype === 'Type0' &&
      font.descendantSubtype === 'CIDFontType2' &&
      font.hasFontFile2 &&
      font.hasToUnicode,
  );
  const standardType1Fonts = fonts.filter((font) => font.subtype === 'Type1');
  const hasHelvetica =
    fonts.some((font) => /Helvetica/i.test(font.baseFont)) ||
    /\/BaseFont\s*\/Helvetica/i.test(pdfBuffer.toString('latin1'));

  return {
    pageCount: pageIds.length,
    fonts,
    embeddedTrueTypeFonts,
    standardType1Fonts,
    hasHelvetica,
    lines,
    text: lines.join('\n'),
  };
}
