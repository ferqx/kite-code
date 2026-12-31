import { open } from 'node:fs/promises';

// A valid, unreferenced sparse stream places the cross-reference table beyond the JSON transport.
export async function writeLargePdf(path: string) {
  const file = await open(path, 'wx');
  try {
    const length = 65 * 1024 * 1024;
    const offsets: number[] = [];
    let source = '%PDF-1.7\n';
    const text = 'BT /F1 18 Tf 40 250 Td <C4E3BAC3> Tj ET';
    for (const body of [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Resources << >> >>',
      '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /GBK-EUC-H /DescendantFonts [6 0 R] >>',
      '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>',
      `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    ]) {
      offsets.push(source.length);
      source += `${offsets.length} 0 obj\n${body}\nendobj\n`;
    }
    offsets.push(source.length);
    source += `8 0 obj\n<< /Length ${length} >>\nstream\n`;
    const tail = '\nendstream\nendobj\n';
    const directory = source.length + length + tail.length;
    const entries = offsets
      .map((offset) => String(offset).padStart(10, '0') + ' 00000 n \n')
      .join('');
    await file.writeFile(source);
    const end =
      tail +
      `xref\n0 9\n0000000000 65535 f \n${entries}trailer\n<< /Size 9 /Root 1 0 R >>\nstartxref\n${directory}\n%%EOF\n`;
    await file.write(end, source.length + length);
    return {
      name: 'large.pdf',
      size: String(source.length + length + end.length),
      mediaType: 'application/pdf',
    };
  } finally {
    await file.close();
  }
}
