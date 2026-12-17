/** Generate deliberately synthetic, valid PDF bytes for the demo and tests. */
export function samplePdf(variation = 1) {
  if (!Number.isInteger(variation)) throw new Error('Use an integer variation');
  const stream = `BT /F1 18 Tf 60 720 Td (PDF provenance sample ${variation}) Tj ET\n`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ];
  let pdf = '%PDF-1.7\n';
  const offsets = [];
  objects.forEach((contents, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${contents}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

export const sampleMetadata = {
  document_id: 'sample-publication',
  title: 'Example credit / Café 📄',
  credits: [{name: 'Example Author', role: 'author'}, {name: 'Example Editor', role: 'editor'}],
  compiler: 'synthetic-compiler-v1',
  compiled_at: '2026-12-17T04:00:00.000Z',
  source: {uri: 'https://example.invalid/repo', revision: 'example-revision'},
};
