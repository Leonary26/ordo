const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'app.js'), 'utf8');
const start = source.indexOf('const CP1252 = new Map');
const end = source.indexOf("$('#download-pdf').addEventListener", start);
assert(start >= 0 && end > start, 'PDF generator block exists in app.js');

const fakePrescription = {
  id: 'fixture-rx', patientId: 'fixture-patient', patient: 'Élodie Démo',
  birth: '1984-02-03', patientPhone: '06 00 00 00 00', date: '2026-12-10T12:00:00.000Z',
  notes: 'Données fictives. Instructions en français : à prendre après le déjeuner.',
  medications: Array.from({ length: 70 }, (_, index) => ({
    name: `Médicament de démonstration ${index + 1}`,
    form: 'comprimé', dose: '500 mg', quantity: '20 unités',
    posology: 'Prendre un comprimé le matin et un le soir, avec un grand verre d’eau.',
    duration: '10 jours', renewals: '0', renewalsOther: '',
  })),
};
const sandbox = {
  state: { clinic: { doctor: 'Dr. Démo', specialty: 'Médecine générale', address: '1 rue Fictive, 75000 Paris', phone: '01 00 00 00 00', rpps: '12345678901' } },
  currentPrescription: () => fakePrescription,
  TextEncoder, Blob, Date, Uint8Array, Map, Math, String, Number, Array, Promise, atob,
};
vm.createContext(sandbox);
  vm.runInContext(`${source.slice(start, end)}\nthis.runPdf = generatePrescriptionPdf; this.assemblePdf = assemblePdf;`, sandbox);

(async () => {
  const blob = await sandbox.runPdf();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const pdf = new TextDecoder('latin1').decode(bytes);
  assert.equal(blob.type, 'application/pdf');
  assert(bytes.length > 5000, 'PDF contains document content');
  assert(pdf.startsWith('%PDF-1.4'));
  assert(pdf.includes('/MediaBox [0 0 595.28 841.89]'), 'Pages use the A4 point dimensions');
  const pageCount = Number(pdf.match(/\/Count (\d+)/)?.[1]);
  assert(pageCount > 1, 'Long prescription paginates over several A4 pages');
  assert(pdf.includes('C96C6F646965') && pdf.includes('44E96D6F'), 'French accented text is encoded in WinAnsi');
  assert(pdf.includes('4F52444F4E4E414E4345') && pdf.includes('52505053'));
  const startXref = Number(pdf.match(/startxref\n(\d+)/)?.[1]);
  assert(Number.isInteger(startXref) && pdf.slice(startXref, startXref + 4) === 'xref', 'Cross-reference table offset is valid');
  const xref = pdf.slice(startXref).split('\n');
  const objectTotal = Number(xref[1].split(' ')[1]);
  for (let id = 1; id < objectTotal; id += 1) {
    const offset = Number(xref[id + 2].slice(0, 10));
    assert(pdf.startsWith(`${id} 0 obj`, offset), `Cross-reference points to PDF object ${id}`);
  }
  const logoFixture = sandbox.assemblePdf(['q 72 0 0 36 471 755 cm /Logo Do Q\n'], new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
  const logoPdf = new TextDecoder('latin1').decode(new Uint8Array(await logoFixture.arrayBuffer()));
  assert(logoPdf.includes('/XObject << /Logo 7 0 R >>') && logoPdf.includes('/Filter /DCTDecode'));
  assert(logoPdf.includes('/Kids [6 0 R]'), 'Page tree points to page objects, not content streams');
  console.log(`PDF smoke test passed: ${bytes.length} bytes, ${pageCount} A4 pages, ${objectTotal - 1} valid objects, logo resource references valid.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
