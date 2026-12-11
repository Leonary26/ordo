/* Ordo is a local-first prototype. All records are encrypted before localStorage writes. */
const STORAGE_KEY = 'ordo.encrypted.v1';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const state = { clinic: {}, patients: [], drafts: [], favorites: [] };
let vaultKey;
let saveQueue = Promise.resolve();
let selectedDraftId = null;

const THEME_KEY = 'ordo.theme';
function applyTheme(theme) {
  const dark = theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const button = $('#theme-toggle');
  if (button) {
    button.setAttribute('aria-label', dark ? 'Activer le mode clair' : 'Activer le mode sombre');
    button.innerHTML = `<span aria-hidden="true">${dark ? '☀' : '☾'}</span><span class="theme-label">Mode ${dark ? 'clair' : 'sombre'}</span>`;
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#17221d' : '#f4f7f5');
}
applyTheme(localStorage.getItem(THEME_KEY) || 'dark');
$('#theme-toggle')?.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem(THEME_KEY, next);
  applyTheme(next);
});

function bytesToBase64(bytes) { return btoa(String.fromCharCode(...new Uint8Array(bytes))); }
function base64ToBytes(text) { return Uint8Array.from(atob(text), ch => ch.charCodeAt(0)); }
async function deriveKey(password, salt) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 310000, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function encryptData(data, key = vaultKey, saltText) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(JSON.stringify(data)));
  const envelope = { version: 1, salt: saltText, iv: bytesToBase64(iv), data: bytesToBase64(cipher) };
  return envelope;
}
async function decryptEnvelope(envelope, key) {
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(envelope.iv) }, key, base64ToBytes(envelope.data));
  return JSON.parse(decoder.decode(plain));
}
function setVaultError(message) { $('#vault-error').textContent = message; }
function openApp() {
  applyTheme(localStorage.getItem(THEME_KEY) || 'dark');
  $('#vault-screen').hidden = true;
  $('#app').hidden = false;
  loadClinic();
  renderPatientOptions();
  renderPatients();
  renderDrafts();
  renderFavorites();
  addMedication();
  updatePreview();
  setView('dashboard');
  renderDashboard();
}
async function saveVault() {
  const saltText = window.__ordoSalt;
  saveQueue = saveQueue.catch(() => {}).then(async () => {
    const envelope = await encryptData(state, vaultKey, saltText);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(envelope));
  });
  try { await saveQueue; } catch (error) { showToast('Impossible d’enregistrer le coffre sur cet appareil.'); throw error; }
}
$('#vault-form').addEventListener('submit', async event => {
  event.preventDefault();
  setVaultError('');
  if (!crypto?.subtle) { setVaultError('Le chiffrement nécessite un navigateur récent. Ouvrez le projet avec VS Code Live Server (localhost).'); return; }
  const password = $('#vault-password').value;
  const raw = localStorage.getItem(STORAGE_KEY);
  try {
    if (!raw) {
      if (password.length < 10) { setVaultError('Choisissez un mot de passe d’au moins 10 caractères.'); return; }
      const salt = crypto.getRandomValues(new Uint8Array(16));
      window.__ordoSalt = bytesToBase64(salt);
      vaultKey = await deriveKey(password, salt);
      Object.assign(state, { clinic: {}, patients: [], drafts: [], favorites: [] });
      await saveVault();
    } else {
      const envelope = JSON.parse(raw);
      window.__ordoSalt = envelope.salt;
      vaultKey = await deriveKey(password, base64ToBytes(envelope.salt));
      Object.assign(state, await decryptEnvelope(envelope, vaultKey));
    }
    $('#vault-password').value = '';
    openApp();
  } catch {
    vaultKey = null;
    setVaultError('Mot de passe incorrect ou coffre illisible. Vérifiez votre mot de passe ou restaurez une sauvegarde valide.');
  }
});
if (localStorage.getItem(STORAGE_KEY)) {
  $('#vault-title').textContent = 'Déverrouiller votre coffre';
  $('#vault-copy').textContent = 'Entrez votre mot de passe pour accéder à vos données chiffrées.';
  $('#vault-password').setAttribute('autocomplete', 'current-password');
  $('#vault-password').removeAttribute('minlength');
  $('#vault-submit').textContent = 'Déverrouiller';
}
$('#lock-button').addEventListener('click', async () => {
  await saveVault();
  vaultKey = null;
  window.location.reload();
});

function showToast(message) {
  const box = $('#validation');
  box.hidden = false;
  box.textContent = message;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => { box.hidden = true; }, 3500);
}
function logActivity(label, detail = '') {
  state.activities ||= [];
  state.activities.unshift({ id: crypto.randomUUID(), label, detail, date: new Date().toISOString() });
  state.activities = state.activities.slice(0, 100);
}
function normalizePatientName(name) {
  return String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('fr');
}
function renderDashboard() {
  const patients = state.patients || [];
  const drafts = state.drafts || [];
  $('#stat-patients').textContent = patients.length;
  $('#stat-prescriptions').textContent = drafts.length;
  $('#stat-consultations').textContent = drafts.length;
  const recentCutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const recentPatients = patients.filter(patient => new Date(patient.createdAt || 0).getTime() >= recentCutoff).length;
  $('#stat-patients-recent').textContent = `${recentPatients} ajouté${recentPatients > 1 ? 's' : ''} ces 30 derniers jours`;
  const chart = $('#activity-chart');
  const months = Array.from({ length: 6 }, (_, index) => {
    const date = new Date(); date.setDate(1); date.setHours(12, 0, 0, 0); date.setMonth(date.getMonth() - (5 - index));
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    const count = drafts.filter(draft => (draft.updatedAt || draft.date || '').slice(0, 7) === key).length;
    return { label: date.toLocaleDateString('fr-FR', { month: 'short' }).replace('.', ''), count };
  });
  const max = Math.max(1, ...months.map(month => month.count));
  chart.replaceChildren();
  months.forEach(month => {
    const column = document.createElement('div'); column.className = 'chart-column';
    const count = document.createElement('span'); count.className = 'chart-count'; count.textContent = month.count || '';
    const track = document.createElement('div'); track.className = 'chart-track';
    const bar = document.createElement('div'); bar.className = 'chart-bar'; bar.style.height = `${month.count ? Math.max(8, month.count / max * 100) : 3}%`; bar.title = `${month.label} : ${month.count} ordonnance${month.count === 1 ? '' : 's'}`;
    track.append(bar); const label = document.createElement('span'); label.className = 'chart-month'; label.textContent = month.label;
    column.append(count, track, label); chart.append(column);
  });
  const activity = $('#recent-activity'); activity.replaceChildren();
  const entries = (state.activities || []).slice(0, 8);
  if (!entries.length) { const empty = document.createElement('div'); empty.className = 'list-empty'; empty.textContent = 'Aucune activité enregistrée pour le moment.'; activity.append(empty); return; }
  entries.forEach(entry => {
    const row = document.createElement('div'); row.className = 'activity-item';
    const marker = document.createElement('span'); marker.className = 'activity-marker';
    const text = document.createElement('div'); text.className = 'activity-copy';
    const title = document.createElement('strong'); title.textContent = entry.label;
    const detail = document.createElement('span'); detail.textContent = entry.detail || '';
    const date = document.createElement('time'); date.textContent = new Date(entry.date).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
    text.append(title, detail); row.append(marker, text, date); activity.append(row);
  });
}
function setView(view) {
  $$('.app-view').forEach(section => { section.hidden = section.id !== `view-${view}`; });
  $$('.nav-button').forEach(button => button.classList.toggle('active', button.dataset.view === view));
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (view === 'dashboard') renderDashboard();
}
$$('.nav-button').forEach(button => button.addEventListener('click', () => setView(button.dataset.view)));
$('#new-from-patients').addEventListener('click', () => { newPrescription(); setView('editor'); });
$('#dashboard-new').addEventListener('click', () => { newPrescription(); setView('editor'); });

function loadClinic() {
  ['doctor', 'specialty', 'rpps', 'phone', 'address'].forEach(id => { $(`#${id}`).value = state.clinic[id] || ''; });
  updateLogo();
}
let clinicTimer;
['doctor', 'specialty', 'rpps', 'phone', 'address'].forEach(id => $(`#${id}`).addEventListener('input', () => {
  state.clinic[id] = $(`#${id}`).value.trim();
  updatePreview();
  $('#settings-saved').textContent = 'Enregistrement…';
  clearTimeout(clinicTimer);
  clinicTimer = setTimeout(async () => { await saveVault(); $('#settings-saved').textContent = `Enregistré à ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}.`; }, 450);
}));

const medicationList = $('#medications');
const medTemplate = $('#med-template');
function medicationData(row) {
  return Object.fromEntries(['name', 'form', 'dose', 'quantity', 'posology', 'duration', 'renewals', 'renewalsOther'].map(key => {
    const selector = key === 'renewalsOther' ? '.med-renewals-other' : `.med-${key}`;
    return [key, $(selector, row)?.value?.trim() || ''];
  }));
}
function populateMedication(row, data = {}) {
  Object.entries(data).forEach(([key, val]) => {
    const selector = key === 'renewalsOther' ? '.med-renewals-other' : `.med-${key}`;
    const element = $(selector, row);
    if (element) element.value = val;
  });
  const other = $('.med-renewals', row).value === 'other';
  $('.renew-other-field', row).hidden = !other;
}
function addMedication(data = {}) {
  const fragment = medTemplate.content.cloneNode(true);
  const row = $('.med-row', fragment);
  populateMedication(row, data);
  $$('input, select', row).forEach(input => {
    input.addEventListener('input', updatePreview);
    input.addEventListener('change', updatePreview);
  });
  $('.med-renewals', row).addEventListener('change', event => {
    $('.renew-other-field', row).hidden = event.target.value !== 'other';
    updatePreview();
  });
  $('.remove-med', row).addEventListener('click', () => { row.remove(); if (!medicationList.children.length) addMedication(); updatePreview(); });
  medicationList.append(fragment);
  updatePreview();
}
$('#add-med').addEventListener('click', () => addMedication());

const val = id => $(`#${id}`).value.trim();
const setText = (id, text) => { $(`#${id}`).textContent = text || ''; };
function currentPrescription() {
  return {
    id: selectedDraftId,
    patientId: $('#patient-select').value || null,
    patient: val('patient'), birth: val('birth'), patientPhone: val('patient-phone'),
    medications: $$('.med-row', medicationList).map(medicationData),
    notes: val('notes'),
    date: new Date().toISOString(),
  };
}
function updatePreview() {
  const doc = state.clinic;
  setText('p-doctor', doc.doctor || 'Dr. Nom Prénom');
  setText('p-specialty', doc.specialty);
  setText('p-address', doc.address);
  setText('p-phone', doc.phone);
  setText('p-rpps', doc.rpps ? `RPPS : ${doc.rpps}` : '');
  updateLogo();
  const prescription = currentPrescription();
  setText('p-patient', prescription.patient || 'Nom du patient');
  const birth = prescription.birth ? new Date(`${prescription.birth}T12:00:00`).toLocaleDateString('fr-FR') : '';
  setText('p-details', [birth ? `Né(e) le ${birth}` : '', prescription.patientPhone].filter(Boolean).join(' · '));
  setText('p-date', new Date().toLocaleDateString('fr-FR'));
  const output = $('#p-meds');
  output.replaceChildren();
  const meds = prescription.medications.filter(m => m.name || m.dose || m.posology || m.form || m.quantity);
  if (!meds.length) {
    const empty = document.createElement('div'); empty.className = 'empty-rx'; empty.textContent = 'La prescription apparaîtra ici.'; output.append(empty);
  }
  meds.forEach(med => {
    const item = document.createElement('div'); item.className = 'rx-item';
    const bullet = document.createElement('div'); bullet.className = 'rx-bullet'; bullet.textContent = '•';
    const content = document.createElement('div');
    const title = document.createElement('div'); title.className = 'rx-name';
    title.textContent = [med.name, med.form, med.dose].filter(Boolean).join(' — ');
    content.append(title);
    const lines = [med.posology, med.duration && `Durée : ${med.duration}`, med.quantity && `Quantité : ${med.quantity}`, med.renewals === 'other' ? `Renouvellement : ${med.renewalsOther}` : Number(med.renewals) ? `Renouvelable ${med.renewals} fois` : ''].filter(Boolean);
    if (lines.length) { const detail = document.createElement('div'); detail.className = 'rx-instruction'; detail.textContent = lines.join(' · '); content.append(detail); }
    item.append(bullet, content); output.append(item);
  });
  $('#p-notes').textContent = prescription.notes;
  $('#p-notes').hidden = !prescription.notes;
  $$('.med-number').forEach((node, index) => { node.textContent = String(index + 1).padStart(2, '0'); });
}
['patient', 'birth', 'patient-phone', 'notes'].forEach(id => $(`#${id}`).addEventListener('input', updatePreview));
function newPrescription() {
  selectedDraftId = null;
  $('#save-draft').textContent = 'Enregistrer l’ordonnance';
  $('#cancel-edit').hidden = true;
  $('#patient-select').value = '';
  $('#patient').value = ''; $('#birth').value = ''; $('#patient-phone').value = ''; $('#notes').value = '';
  $('#save-patient').checked = true;
  medicationList.replaceChildren(); addMedication(); updatePreview();
}
$('#clear-form').addEventListener('click', newPrescription);
$('#patient-select').addEventListener('change', () => {
  const patient = state.patients.find(item => item.id === $('#patient-select').value);
  if (patient) {
    $('#patient').value = patient.name; $('#birth').value = patient.birth || ''; $('#patient-phone').value = patient.phone || '';
    $('#save-patient').checked = false;
  } else { $('#patient').value = ''; $('#birth').value = ''; $('#patient-phone').value = ''; $('#save-patient').checked = true; }
  updatePreview();
});
function renderPatientOptions() {
  const select = $('#patient-select');
  const selected = select.value;
  select.replaceChildren(new Option('Nouveau patient', ''));
  [...state.patients].sort((a, b) => a.name.localeCompare(b.name, 'fr')).forEach(patient => select.add(new Option(patient.name, patient.id)));
  if (state.patients.some(patient => patient.id === selected)) select.value = selected;
  $('#patient-count').textContent = state.patients.length;
}
function saveCurrentPatient() {
  if (!$('#save-patient').checked) return;
  const name = val('patient'); if (!name) return;
  let patient = state.patients.find(item => item.id === $('#patient-select').value) || state.patients.find(item => normalizePatientName(item.name) === normalizePatientName(name));
  if (!patient) { patient = { id: crypto.randomUUID(), createdAt: new Date().toISOString() }; state.patients.push(patient); logActivity('Patient ajouté', name); }
  patient.name = name; patient.birth = val('birth'); patient.phone = val('patient-phone'); patient.updatedAt = new Date().toISOString();
  $('#patient-select').value = patient.id;
  renderPatientOptions(); $('#patient-select').value = patient.id;
}

function validatePrescription() {
  if (!val('patient')) return 'Ajoutez le nom et le prénom du patient.';
  const meds = $$('.med-row', medicationList);
  if (!meds.some(row => $('.med-name', row).value.trim())) return 'Ajoutez au moins un médicament.';
  for (const [index, row] of meds.entries()) {
    if (!$('.med-name', row).value.trim()) return `Renseignez le médicament ${index + 1} ou supprimez cette ligne.`;
    if (!$('.med-posology', row).value.trim()) return `Renseignez la posologie du médicament ${index + 1}.`;
    if ($('.med-renewals', row).value === 'other' && !$('.med-renewals-other', row).value.trim()) return `Précisez le renouvellement du médicament ${index + 1}.`;
  }
  return '';
}
function validateForPrint() {
  const missing = [];
  if (!state.clinic.doctor?.trim()) missing.push('nom du médecin');
  if (!state.clinic.specialty?.trim()) missing.push('spécialité');
  if (!state.clinic.address?.trim()) missing.push('adresse du cabinet');
  if (!state.clinic.phone?.trim()) missing.push('téléphone du cabinet');
  if (!state.clinic.rpps?.trim()) missing.push('numéro RPPS');
  if (state.clinic.rpps?.trim() && !/^\d{11}$/.test(state.clinic.rpps.trim())) return 'Le numéro RPPS doit contenir 11 chiffres.';
  return missing.length ? `Complétez les informations du cabinet : ${missing.join(', ')}.` : '';
}
async function persistCurrentDraft() {
  saveCurrentPatient();
  const prescription = currentPrescription();
  if (!prescription.id) prescription.id = crypto.randomUUID();
  prescription.patientName = val('patient');
  const previous = state.drafts.find(item => item.id === prescription.id);
  prescription.date = previous?.date || prescription.date;
  prescription.updatedAt = new Date().toISOString();
  const index = state.drafts.findIndex(item => item.id === prescription.id);
  if (index >= 0) { state.drafts[index] = prescription; logActivity('Ordonnance modifiée', prescription.patientName); }
  else { state.drafts.unshift(prescription); logActivity('Ordonnance créée', prescription.patientName); }
  selectedDraftId = prescription.id;
  await saveVault(); renderDrafts(); renderPatients(); renderDashboard();
  $('#save-draft').textContent = 'Mettre à jour l’ordonnance';
  $('#cancel-edit').hidden = false;
}
$('#save-draft').addEventListener('click', async () => {
  const error = validatePrescription(); if (error) { showToast(error); return; }
  try { await persistCurrentDraft(); showToast(selectedDraftId ? 'Ordonnance enregistrée dans le coffre.' : 'Ordonnance enregistrée.'); }
  catch { showToast('L’enregistrement a échoué. Réessayez.'); }
});
async function printPrescription() {
  const error = validatePrescription() || validateForPrint(); if (error) { showToast(error); return; }
  try {
    await persistCurrentDraft();
    logActivity('Ordonnance préparée pour impression / PDF', val('patient'));
    await saveVault();
    window.print();
  } catch { showToast('Impossible de préparer le document. Vérifiez le stockage local.'); }
}
$('#print').addEventListener('click', printPrescription);
const CP1252 = new Map([[0x20ac,0x80],[0x201a,0x82],[0x0192,0x83],[0x201e,0x84],[0x2026,0x85],[0x2020,0x86],[0x2021,0x87],[0x02c6,0x88],[0x2030,0x89],[0x0160,0x8a],[0x2039,0x8b],[0x0152,0x8c],[0x017d,0x8e],[0x2018,0x91],[0x2019,0x92],[0x201c,0x93],[0x201d,0x94],[0x2022,0x95],[0x2013,0x96],[0x2014,0x97],[0x02dc,0x98],[0x2122,0x99],[0x0161,0x9a],[0x203a,0x9b],[0x0153,0x9c],[0x017e,0x9e],[0x0178,0x9f]]);
function pdfHex(text) {
  const bytes = [];
  for (const char of String(text ?? '')) {
    const point = char.codePointAt(0);
    const byte = point <= 0xff ? point : CP1252.get(point);
    if (byte !== undefined) bytes.push(byte);
    else if (point <= 0xffff) bytes.push(0x3f);
    else bytes.push(0x3f);
  }
  return `<${bytes.map(byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase()}>`;
}
function pdfText(text, x, y, size = 10, bold = false, color = '0.15 0.15 0.16') {
  return `BT /${bold ? 'F2' : 'F1'} ${size} Tf ${color} rg 1 0 0 1 ${x} ${y} Tm ${pdfHex(text)} Tj ET\n`;
}
function wrapPdfText(value, max = 88) {
  const words = String(value || '').split(/\s+/); const lines = []; let line = '';
  words.forEach(word => { if (!word) return; if (line && `${line} ${word}`.length > max) { lines.push(line); line = word; } else line = line ? `${line} ${word}` : word; });
  if (line) lines.push(line); return lines.length ? lines : [''];
}
async function clinicLogoJpeg() {
  if (!state.clinic.logo) return null;
  try {
    const image = new Image(); image.src = state.clinic.logo;
    await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; });
    const canvas = document.createElement('canvas'); canvas.width = 360; canvas.height = 180;
    const context = canvas.getContext('2d'); context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height);
    const scale = Math.min(canvas.width / image.width, canvas.height / image.height);
    const width = image.width * scale; const height = image.height * scale;
    context.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
    return Uint8Array.from(atob(canvas.toDataURL('image/jpeg', .88).split(',')[1]), char => char.charCodeAt(0));
  } catch { return null; }
}
function assemblePdf(contentPages, jpeg) {
  const pageCount = contentPages.length; const imageId = jpeg ? 5 + pageCount * 2 : null;
  const objects = [];
  const ascii = text => new TextEncoder().encode(text);
  objects.push(ascii('<< /Type /Catalog /Pages 2 0 R >>'));
  objects.push(ascii(`<< /Type /Pages /Kids [${contentPages.map((_, index) => `${6 + index * 2} 0 R`).join(' ')}] /Count ${pageCount} >>`));
  objects.push(ascii('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'));
  objects.push(ascii('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'));
  contentPages.forEach((content, index) => {
    const stream = ascii(content); const contentId = 5 + index * 2; const pageId = 6 + index * 2;
    objects.push({ head: ascii(`<< /Length ${stream.length} >>\nstream\n`), stream, tail: ascii('\nendstream') });
    const xobject = imageId ? ` /XObject << /Logo ${imageId} 0 R >>` : '';
    objects.push(ascii(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xobject} >> /Contents ${contentId} 0 R >>`));
  });
  if (jpeg) objects.push({ head: ascii(`<< /Type /XObject /Subtype /Image /Width 360 /Height 180 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`), stream: jpeg, tail: ascii('\nendstream') });
  const parts = [ascii('%PDF-1.4\n%âãÏÓ\n')]; const offsets = [0]; let length = parts[0].length;
  objects.forEach((object, index) => {
    offsets.push(length); const start = ascii(`${index + 1} 0 obj\n`); parts.push(start); length += start.length;
    const body = object instanceof Uint8Array ? [object] : [object.head, object.stream, object.tail];
    body.forEach(part => { parts.push(part); length += part.length; });
    const end = ascii('\nendobj\n'); parts.push(end); length += end.length;
  });
  const xrefOffset = length; let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.slice(1).forEach(offset => { xref += `${String(offset).padStart(10, '0')} 00000 n \n`; });
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  parts.push(ascii(xref)); return new Blob(parts, { type: 'application/pdf' });
}
async function generatePrescriptionPdf() {
  const prescription = currentPrescription(); const doc = state.clinic;
  const pages = []; let stream = ''; let y = 785;
  const addText = (text, size = 10, bold = false, x = 52, color) => { stream += pdfText(text, x, y, size, bold, color); y -= size + 6; };
  const rule = () => { stream += `0.82 0.82 0.82 RG 0.6 w 52 ${y} m 543 ${y} l S\n`; y -= 20; };
  const newPage = () => { if (stream) pages.push(stream); stream = ''; y = 785; addText(doc.doctor || 'Médecin', 16, true); if (doc.specialty) addText(doc.specialty, 10); if (doc.address) addText(doc.address, 9); if (doc.phone) addText(`Tél. ${doc.phone}`, 9); if (doc.rpps) addText(`RPPS : ${doc.rpps}`, 9); y -= 4; rule(); };
  newPage();
  if (doc.logo) stream += 'q 72 0 0 36 471 755 cm /Logo Do Q\n';
  addText('ORDONNANCE', 12, true, 52, '0.78 0.36 0.13'); y -= 5;
  addText(prescription.patient || 'Patient', 13, true);
  if (prescription.birth) addText(`Né(e) le ${new Date(`${prescription.birth}T12:00:00`).toLocaleDateString('fr-FR')}`, 9);
  if (prescription.patientPhone) addText(`Téléphone : ${prescription.patientPhone}`, 9);
  y -= 8; rule();
  const writeLines = (text, options = {}) => wrapPdfText(text, options.max || 88).forEach((line, index) => { if (y < 72) newPage(); addText(line, options.size || 10, options.bold && index === 0, 52 + (options.indent || 0), options.color); });
  const meds = prescription.medications.filter(med => med.name || med.form || med.dose || med.posology || med.quantity);
  meds.forEach((med, index) => {
    if (y < 115) newPage();
    writeLines(`${index + 1}. ${[med.name, med.form, med.dose].filter(Boolean).join(' — ')}`, { size: 11, bold: true });
    [med.posology, med.quantity && `Quantité : ${med.quantity}`, med.duration && `Durée : ${med.duration}`, med.renewals === 'other' ? `Renouvellement : ${med.renewalsOther}` : Number(med.renewals) ? `Renouvelable ${med.renewals} fois` : ''].filter(Boolean).forEach(line => writeLines(line, { size: 9, indent: 16 }));
    y -= 9;
  });
  if (prescription.notes) { y -= 8; writeLines('Recommandations', { size: 10, bold: true }); writeLines(prescription.notes, { size: 9 }); }
  const dateLabel = new Date(prescription.date || Date.now()).toLocaleDateString('fr-FR');
  if (y < 110) newPage();
  y = Math.min(y - 28, 150); addText(`Fait le ${dateLabel}`, 9); y -= 18; addText('Signature et cachet du médecin', 9);
  pages.push(stream);
  return assemblePdf(pages, await clinicLogoJpeg());
}
$('#download-pdf').addEventListener('click', async () => {
  const error = validatePrescription() || validateForPrint(); if (error) { showToast(error); return; }
  try {
    await persistCurrentDraft();
    const pdf = await generatePrescriptionPdf();
    if (pdf.size < 500 || pdf.type !== 'application/pdf') throw new Error('PDF invalide');
    logActivity('PDF téléchargé', val('patient')); await saveVault(); renderDashboard();
    const patientSlug = val('patient').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '') || 'Patient';
    const dateSlug = new Date().toISOString().slice(0, 10);
    const link = document.createElement('a'); link.href = URL.createObjectURL(pdf); link.download = `Ordonnance_${patientSlug}_${dateSlug}.pdf`; link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000); showToast('PDF téléchargé.');
  } catch (error) { console.error('PDF generation failed', error); showToast('Le PDF n’a pas pu être généré. Vérifiez les informations et réessayez.'); }
});
$('#cancel-edit').addEventListener('click', () => { newPrescription(); setView('editor'); showToast('Modifications annulées.'); });

function renderDrafts() {
  const target = $('#draft-list'); target.replaceChildren();
  const drafts = [...state.drafts].sort((a, b) => new Date(b.updatedAt || b.date) - new Date(a.updatedAt || a.date)).slice(0, 6);
  if (!drafts.length) { const empty = document.createElement('div'); empty.className = 'list-empty'; empty.textContent = 'Aucun brouillon enregistré.'; target.append(empty); return; }
  drafts.forEach(draft => {
    const row = document.createElement('div'); row.className = 'draft-row';
    const text = document.createElement('div'); text.className = 'draft-meta';
    const name = document.createElement('strong'); name.textContent = draft.patientName || draft.patient || 'Patient sans nom';
    const date = document.createElement('span'); date.textContent = new Date(draft.updatedAt || draft.date).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
    text.append(name, date);
    const actions = document.createElement('div'); actions.className = 'row-actions';
    const open = document.createElement('button'); open.className = 'link-button'; open.textContent = 'Ouvrir'; open.addEventListener('click', () => loadDraft(draft.id));
    const del = document.createElement('button'); del.className = 'link-button danger'; del.textContent = 'Supprimer'; del.addEventListener('click', async () => {
      if (!confirm(`Supprimer l’ordonnance de ${draft.patientName || draft.patient || 'ce patient'} ? Cette action est définitive.`)) return;
      const previousDrafts = state.drafts; const previousActivities = state.activities;
      state.drafts = state.drafts.filter(item => item.id !== draft.id); logActivity('Ordonnance supprimée', draft.patientName || draft.patient || '');
      try { await saveVault(); renderDrafts(); renderPatients(); renderDashboard(); showToast('Ordonnance supprimée.'); }
      catch { state.drafts = previousDrafts; state.activities = previousActivities; renderDrafts(); renderPatients(); }
    });
    actions.append(open, del); row.append(text, actions); target.append(row);
  });
}
function loadDraft(id) {
  const draft = state.drafts.find(item => item.id === id); if (!draft) return;
  selectedDraftId = draft.id;
  $('#patient-select').value = draft.patientId || '';
  $('#patient').value = draft.patient || draft.patientName || '';
  $('#birth').value = draft.birth || ''; $('#patient-phone').value = draft.patientPhone || ''; $('#notes').value = draft.notes || '';
  medicationList.replaceChildren(); (draft.medications || []).forEach(med => addMedication(med)); if (!draft.medications?.length) addMedication();
  updatePreview(); setView('editor'); showToast('Brouillon ouvert.');
  $('#save-draft').textContent = 'Mettre à jour l’ordonnance';
  $('#cancel-edit').hidden = false;
}
function renderPatients(filter = '') {
  renderPatientOptions();
  const target = $('#patient-list'); target.replaceChildren();
  const query = filter.trim().toLocaleLowerCase('fr');
  const patients = [...state.patients].filter(patient => `${patient.name} ${patient.phone || ''}`.toLocaleLowerCase('fr').includes(query)).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  $('#directory-total').textContent = `${patients.length} dossier${patients.length === 1 ? '' : 's'}`;
  if (!patients.length) { const empty = document.createElement('div'); empty.className = 'list-empty'; empty.textContent = query ? 'Aucun patient trouvé.' : 'Aucun dossier patient. Enregistrez un patient depuis une ordonnance.'; target.append(empty); return; }
  patients.forEach(patient => {
    const row = document.createElement('div'); row.className = 'patient-row';
    const info = document.createElement('div'); info.className = 'patient-meta';
    const name = document.createElement('strong'); name.textContent = patient.name;
    const details = document.createElement('span'); details.textContent = [patient.birth ? new Date(`${patient.birth}T12:00:00`).toLocaleDateString('fr-FR') : '', patient.phone || ''].filter(Boolean).join(' · ') || 'Aucune autre information';
    info.append(name, details);
    const patientDrafts = state.drafts.filter(draft => draft.patientId === patient.id || (draft.patientId == null && normalizePatientName(draft.patientName || draft.patient) === normalizePatientName(patient.name)));
    const count = patientDrafts.length;
    const actions = document.createElement('div'); actions.className = 'row-actions';
    const records = document.createElement('span'); records.className = 'field-hint'; records.textContent = `${count} ordonnance${count === 1 ? '' : 's'}`;
    const open = document.createElement('button'); open.className = 'link-button'; open.textContent = 'Nouvelle ordonnance'; open.addEventListener('click', () => { newPrescription(); $('#patient-select').value = patient.id; $('#patient').value = patient.name; $('#birth').value = patient.birth || ''; $('#patient-phone').value = patient.phone || ''; $('#save-patient').checked = false; updatePreview(); setView('editor'); });
    const editButton = document.createElement('button'); editButton.className = 'link-button'; editButton.textContent = 'Modifier'; editButton.addEventListener('click', () => editPatient(patient));
    const historyButton = document.createElement('button'); historyButton.className = 'link-button'; historyButton.textContent = `Historique · ${count} consultation${count === 1 ? '' : 's'}`;
    const history = document.createElement('div'); history.className = 'patient-history'; history.hidden = true;
    historyButton.addEventListener('click', () => {
      history.hidden = !history.hidden;
      history.replaceChildren();
      if (history.hidden) return;
      const drafts = [...patientDrafts].sort((a, b) => new Date(b.updatedAt || b.date) - new Date(a.updatedAt || a.date));
      if (!drafts.length) { history.textContent = 'Aucune ordonnance enregistrée pour ce patient.'; return; }
      drafts.forEach(draft => { const button = document.createElement('button'); button.className = 'link-button history-link'; button.textContent = `${new Date(draft.updatedAt || draft.date).toLocaleDateString('fr-FR')} · ${(draft.medications || []).map(med => med.name).filter(Boolean).join(', ') || 'Ordonnance'}`; button.addEventListener('click', () => loadDraft(draft.id)); history.append(button); });
    });
    const del = document.createElement('button'); del.className = 'link-button danger'; del.textContent = 'Supprimer'; del.addEventListener('click', async () => {
      if (!confirm(`Supprimer le dossier de ${patient.name} et ses ordonnances enregistrées ?`)) return;
      const previousPatients = state.patients; const previousDrafts = state.drafts; const previousActivities = state.activities;
      state.patients = state.patients.filter(item => item.id !== patient.id);
      state.drafts = state.drafts.filter(item => item.patientId !== patient.id && !(item.patientId == null && normalizePatientName(item.patientName || item.patient) === normalizePatientName(patient.name)));
      logActivity('Patient supprimé', patient.name);
      try { await saveVault(); renderPatients($('#patient-search').value); renderDrafts(); renderDashboard(); showToast('Dossier patient et ordonnances associées supprimés.'); }
      catch { state.patients = previousPatients; state.drafts = previousDrafts; state.activities = previousActivities; renderPatients($('#patient-search').value); renderDrafts(); }
    });
    actions.append(records, editButton, historyButton, open, del); row.append(info, actions);
    const entry = document.createElement('div'); entry.className = 'patient-entry'; entry.append(row, history); target.append(entry);
  });
}
$('#patient-search').addEventListener('input', () => renderPatients($('#patient-search').value));

function resetPatientForm() {
  $('#patient-form').reset(); $('#patient-record-id').value = '';
  $('#patient-form-title').textContent = 'Ajouter un patient'; $('#patient-submit').textContent = 'Ajouter le patient';
  $('#cancel-patient-edit').hidden = true;
}
function editPatient(patient) {
  $('#patient-record-id').value = patient.id;
  $('#record-name').value = patient.name || ''; $('#record-birth').value = patient.birth || ''; $('#record-phone').value = patient.phone || '';
  $('#patient-form-title').textContent = `Modifier ${patient.name}`; $('#patient-submit').textContent = 'Enregistrer les modifications';
  $('#cancel-patient-edit').hidden = false; $('#record-name').focus();
  document.querySelector('.patient-editor-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
$('#cancel-patient-edit').addEventListener('click', resetPatientForm);
$('#patient-form').addEventListener('submit', async event => {
  event.preventDefault();
  const name = $('#record-name').value.trim();
  if (!name) { showToast('Le nom du patient est obligatoire.'); return; }
  const id = $('#patient-record-id').value;
  const duplicate = state.patients.find(patient => patient.id !== id && normalizePatientName(patient.name) === normalizePatientName(name));
  if (duplicate) { showToast(`Un dossier existe déjà pour ${duplicate.name}. Ouvrez-le pour le modifier.`); return; }
  let patient = state.patients.find(item => item.id === id);
  const originalPatient = patient ? { ...patient } : null;
  const previousPatients = state.patients.map(item => item === patient ? originalPatient : item);
  const previousActivities = state.activities;
  if (!patient) { patient = { id: crypto.randomUUID(), createdAt: new Date().toISOString() }; state.patients.push(patient); logActivity('Patient ajouté', name); }
  else logActivity('Dossier patient modifié', name);
  patient.name = name; patient.birth = $('#record-birth').value; patient.phone = $('#record-phone').value.trim(); patient.updatedAt = new Date().toISOString();
  try { await saveVault(); resetPatientForm(); renderPatients($('#patient-search').value); renderDashboard(); showToast(id ? 'Dossier patient mis à jour.' : 'Patient ajouté.'); }
  catch { state.patients = previousPatients; state.activities = previousActivities; renderPatients($('#patient-search').value); showToast('Impossible d’enregistrer le dossier. Réessayez.'); }
});

function renderFavorites() {
  const list = $('#favorite-list'); const options = $('#favorite-options'); list.replaceChildren(); options.replaceChildren();
  if (!state.favorites.length) { const empty = document.createElement('span'); empty.className = 'field-hint'; empty.textContent = 'Aucun favori enregistré.'; list.append(empty); return; }
  state.favorites.forEach((favorite, index) => {
    const option = document.createElement('option'); option.value = favorite; options.append(option);
    const chip = document.createElement('span'); chip.className = 'favorite-chip'; chip.textContent = favorite;
    const del = document.createElement('button'); del.type = 'button'; del.textContent = '×'; del.setAttribute('aria-label', `Supprimer ${favorite} des favoris`);
    del.addEventListener('click', async () => {
      if (!confirm(`Retirer « ${favorite} » des médicaments favoris ?`)) return;
      const removed = state.favorites.splice(index, 1)[0];
      try { await saveVault(); renderFavorites(); showToast('Favori supprimé.'); }
      catch { state.favorites.splice(index, 0, removed); renderFavorites(); }
    });
    chip.append(del); list.append(chip);
  });
}
$('#add-favorite').addEventListener('click', async () => {
  const text = $('#favorite-input').value.trim(); if (!text) { $('#favorite-input').focus(); return; }
  if (state.favorites.some(item => item.toLocaleLowerCase('fr') === text.toLocaleLowerCase('fr'))) { showToast('Ce favori existe déjà.'); return; }
  state.favorites.push(text);
  try { await saveVault(); $('#favorite-input').value = ''; renderFavorites(); showToast('Favori ajouté.'); }
  catch { state.favorites = state.favorites.filter(item => item !== text); }
});

function updateLogo() {
  const image = $('#paper-logo');
  if (state.clinic.logo) image.src = state.clinic.logo; else image.removeAttribute('src');
  image.hidden = !state.clinic.logo;
  $('#paper-logo-wrap').classList.toggle('has-logo', Boolean(state.clinic.logo));
  $('#logo-status').textContent = state.clinic.logo ? 'Logo enregistré dans le coffre.' : 'Aucun logo chargé.';
  $('#remove-logo').hidden = !state.clinic.logo;
}
$('#logo-input').addEventListener('change', event => {
  const file = event.target.files[0];
  if (!file) return;
  if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 500 * 1024) {
    showToast('Choisissez une image PNG ou JPEG de 500 Ko maximum.'); event.target.value = ''; return;
  }
  const reader = new FileReader();
  reader.onload = async () => { state.clinic.logo = reader.result; await saveVault(); updateLogo(); showToast('Logo enregistré dans le coffre.'); };
  reader.readAsDataURL(file);
});
$('#remove-logo').addEventListener('click', async () => {
  if (!state.clinic.logo || !confirm('Supprimer le logo du cabinet ?')) return;
  const logo = state.clinic.logo; delete state.clinic.logo;
  try { await saveVault(); updateLogo(); $('#logo-input').value = ''; showToast('Logo supprimé.'); }
  catch { state.clinic.logo = logo; updateLogo(); }
});

$('#export-backup').addEventListener('click', async () => {
  await saveVault();
  const blob = new Blob([JSON.stringify(JSON.parse(localStorage.getItem(STORAGE_KEY)), null, 2)], { type: 'application/json' });
  const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = `ordo-sauvegarde-${new Date().toISOString().slice(0, 10)}.json`; link.click(); URL.revokeObjectURL(link.href);
  showToast('Sauvegarde chiffrée téléchargée.');
});
$('#import-backup').addEventListener('change', async event => {
  const file = event.target.files[0]; if (!file) return;
  try {
    const envelope = JSON.parse(await file.text());
    if (envelope.version !== 1 || !envelope.salt || !envelope.iv || !envelope.data) throw new Error('Format non reconnu');
    const password = prompt('Mot de passe utilisé pour créer cette sauvegarde :'); if (password === null) return;
    const key = await deriveKey(password, base64ToBytes(envelope.salt));
    const imported = await decryptEnvelope(envelope, key);
    if (!Array.isArray(imported.patients) || !Array.isArray(imported.drafts)) throw new Error('Données invalides');
    if (!confirm('Cette opération remplace les données actuelles de ce coffre. Continuer ?')) return;
    Object.assign(state, imported); vaultKey = key; window.__ordoSalt = envelope.salt;
    await saveVault(); loadClinic(); renderPatientOptions(); renderPatients(); renderDrafts(); renderFavorites(); newPrescription();
    showToast('Sauvegarde restaurée.');
  } catch { showToast('Sauvegarde invalide ou mot de passe incorrect.'); }
  finally { event.target.value = ''; }
});

