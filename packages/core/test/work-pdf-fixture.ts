export function pdf() {
  const page = (id: number) => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F 7 0 R >> >> /Contents ' + id + ' 0 R >>'
  const stream = (s: string) => {
    const content = 'BT /F 12 Tf 20 120 Td (' + s + ') Tj ET'
    return '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream'
  }
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>',
    page(4), stream('Budget 1234'), page(6), stream('Freight 157'), '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  let out = '%PDF-1.4\n', xref = 'xref\n0 8\n0000000000 65535 f \n'
  objects.forEach((o, i) => {
    xref += String(out.length).padStart(10, '0') + ' 00000 n \n'
    out += (i + 1) + ' 0 obj\n' + o + '\nendobj\n'
  })
  return Buffer.from(out + xref + 'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n' + out.length + '\n%%EOF\n')
}
