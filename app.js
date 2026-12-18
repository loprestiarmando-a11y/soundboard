/* Soundboard v2 - JavaScript puro, nessuna libreria.
 * I suoni vengono salvati nel browser con IndexedDB (database "soundboard", archivio "sounds").
 * Ogni suono: { id, name, color, emoji, audio (Blob), image (Blob|null), order, volume (0-1), loop (bool) }
 * La riproduzione usa la Web Audio API: permette il volume per tasto anche su iPhone
 * (dove il volume dei normali elementi <audio> è bloccato) e fa partire i suoni senza ritardo.
 */
'use strict';

const COLORS = ['#ff4f5e', '#ff8a3d', '#ffd23f', '#4cd964', '#2ec4b6',
                '#4f8cff', '#8e5cff', '#ff5cc8', '#8d6e63', '#607d8b'];
const KEYS = '1234567890QWERTYUIOPASDFGHJKLZXCVBNM'.split(''); // scorciatoie in ordine di posizione
const MAX_IMAGE_SIZE = 300; // le immagini vengono ridotte a 300x300 px per occupare poco spazio

/* ================= Database (IndexedDB) ================= */
const DB = {
  db: null,

  open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('soundboard', 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('sounds', { keyPath: 'id' });
      };
      req.onsuccess = () => { this.db = req.result; resolve(); };
      req.onerror = () => reject(req.error);
    });
  },

  run(mode, fn) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('sounds', mode);
      const store = tx.objectStore('sounds');
      const req = fn(store);
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  },

  getAll() { return this.run('readonly', s => s.getAll()); },
  put(sound) { return this.run('readwrite', s => s.put(sound)); },
  putMany(list) { return this.run('readwrite', s => { list.forEach(x => s.put(x)); }); },
  remove(id) { return this.run('readwrite', s => s.delete(id)); },
};

/* ================= Stato ================= */
let sounds = [];                 // elenco suoni, ordinato per "order"
const buffers = new Map();       // id -> Promise<AudioBuffer> (audio già decodificato)
const imgUrls = new Map();       // id -> URL dell'immagine
let editMode = false;

const $ = id => document.getElementById(id);
const grid = $('grid');
const byId = id => sounds.find(s => s.id === id);

/* ================= Motore audio (Web Audio API) ================= */
const AC = window.AudioContext || window.webkitAudioContext;
const ctx = new AC();
// Su iPhone fa suonare l'app anche con l'interruttore silenzioso attivo (Safari 17+)
try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}

let current = null;   // { id, src } del suono in riproduzione
let playToken = 0;    // evita sovrapposizioni se si toccano tasti molto velocemente

function decode(blob) {
  return blob.arrayBuffer().then(ab =>
    new Promise((resolve, reject) => ctx.decodeAudioData(ab, resolve, reject)));
}

function loadSound(sound) {
  const p = decode(sound.audio);
  p.catch(() => {});
  buffers.set(sound.id, p);
  if (imgUrls.has(sound.id)) URL.revokeObjectURL(imgUrls.get(sound.id));
  if (sound.image) imgUrls.set(sound.id, URL.createObjectURL(sound.image));
  else imgUrls.delete(sound.id);
}

function unloadSound(id) {
  buffers.delete(id);
  if (imgUrls.has(id)) URL.revokeObjectURL(imgUrls.get(id));
  imgUrls.delete(id);
}

function setPlaying(id, on) {
  const tile = grid.querySelector(`[data-id="${id}"]`);
  if (tile) tile.classList.toggle('playing', on);
}

function stopAll() {
  playToken++;
  if (current) {
    current.src.onended = null;
    try { current.src.stop(); } catch {}
    setPlaying(current.id, false);
    current = null;
  }
  document.querySelectorAll('.tile.playing').forEach(t => t.classList.remove('playing'));
}

// Suona un buffer: un solo suono alla volta
function startBuffer(id, buffer, volume, loop) {
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.loop = loop;
  const gain = ctx.createGain();
  gain.gain.value = volume;
  src.connect(gain).connect(ctx.destination);
  const entry = { id, src };
  current = entry;
  src.onended = () => {
    if (current === entry) { current = null; setPlaying(id, false); }
  };
  setPlaying(id, true);
  src.start();
}

async function play(id) {
  const s = byId(id);
  if (!s) return;
  if (ctx.state !== 'running') ctx.resume();   // deve avvenire dentro il tocco
  const wasPlayingThis = current && current.id === id;
  stopAll();
  if (wasPlayingThis && s.loop) return;        // suono in loop: il secondo tocco lo ferma
  const token = playToken;
  let buffer;
  try { buffer = await buffers.get(id); }
  catch { return toast('Impossibile riprodurre questo file audio'); }
  if (token !== playToken) return;             // nel frattempo è stato toccato altro
  startBuffer(id, buffer, s.volume ?? 1, !!s.loop);
}

/* ================= Disegno della griglia ================= */
function render() {
  grid.innerHTML = '';
  sounds.sort((a, b) => a.order - b.order);
  sounds.forEach((s, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tile';
    btn.dataset.id = s.id;
    btn.setAttribute('aria-label', s.name);
    if (current && current.id === s.id) btn.classList.add('playing');

    const circle = document.createElement('span');
    circle.className = 'tile-circle';
    circle.style.background = s.color;
    const imgUrl = imgUrls.get(s.id);
    if (imgUrl) {
      const img = document.createElement('img');
      img.src = imgUrl;
      img.alt = '';
      img.draggable = false;
      circle.appendChild(img);
    } else {
      circle.appendChild(document.createTextNode(s.emoji || '🔊'));
    }
    if (KEYS[i]) {
      const key = document.createElement('span');
      key.className = 'tile-key';
      key.textContent = KEYS[i];
      circle.appendChild(key);
    }
    if (s.loop) {
      const loop = document.createElement('span');
      loop.className = 'tile-loop';
      loop.textContent = '🔁';
      circle.appendChild(loop);
    }

    const name = document.createElement('span');
    name.className = 'tile-name';
    name.textContent = s.name;

    btn.append(circle, name);
    btn.addEventListener('click', () => {
      if (suppressClick) { suppressClick = false; return; }
      editMode ? openDialog(s.id) : play(s.id);
    });
    btn.addEventListener('pointerdown', e => startDrag(e, btn));
    grid.appendChild(btn);
  });
  $('empty').hidden = sounds.length > 0;
}

function setEditMode(on) {
  editMode = on;
  if (on) stopAll();
  document.body.classList.toggle('editing', on);
  $('btn-edit').setAttribute('aria-pressed', String(on));
  $('btn-edit').textContent = on ? '✅ Fine' : '✏️ Modifica';
  $('edit-hint').hidden = !on;
}

/* ================= Riordino trascinando (solo in modalità modifica) ================= */
let suppressClick = false;

function startDrag(e, tile) {
  suppressClick = false;
  if (!editMode || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const r0 = tile.getBoundingClientRect();
  const offX = e.clientX - r0.left, offY = e.clientY - r0.top;
  const startX = e.clientX, startY = e.clientY;
  let dragging = false;

  const place = ev => {
    tile.style.transform = '';
    const r = tile.getBoundingClientRect();
    tile.style.transform = `translate(${ev.clientX - offX - r.left}px, ${ev.clientY - offY - r.top}px)`;
  };

  const onMove = ev => {
    if (ev.pointerId !== e.pointerId) return;
    if (!dragging) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 8) return;
      dragging = true;
      tile.classList.add('dragging');
    }
    ev.preventDefault();
    // trova il tasto sotto il dito/mouse e sposta quello trascinato lì
    const tiles = [...grid.children];
    const target = tiles.find(t => {
      if (t === tile) return false;
      const r = t.getBoundingClientRect();
      return ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
    });
    if (target) {
      const from = tiles.indexOf(tile), to = tiles.indexOf(target);
      grid.insertBefore(tile, from < to ? target.nextSibling : target);
    }
    place(ev);
  };

  const onEnd = async ev => {
    if (ev.pointerId !== e.pointerId) return;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onEnd);
    window.removeEventListener('pointercancel', onEnd);
    if (!dragging) return;
    // evita che il rilascio apra la finestra di modifica
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 100);
    tile.classList.remove('dragging');
    tile.style.transform = '';
    // salva il nuovo ordine
    [...grid.children].forEach((t, i) => { const s = byId(t.dataset.id); if (s) s.order = i; });
    render();
    try { await DB.putMany(sounds); } catch { toast('Ordine non salvato'); }
  };

  // ascolto su tutta la pagina: il tasto si sposta nella griglia mentre lo trascini
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onEnd);
  window.addEventListener('pointercancel', onEnd);
}

/* ================= Scorciatoie da tastiera ================= */
document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  if (document.querySelector('dialog[open]')) return;
  if (e.target.closest && e.target.closest('input, textarea')) return;
  if (e.key === 'Escape' || e.key === ' ') {
    e.preventDefault();
    stopAll();
    return;
  }
  const i = KEYS.indexOf(e.key.toUpperCase());
  if (i >= 0 && sounds[i] && !editMode) {
    e.preventDefault();
    play(sounds[i].id);
  }
});

/* ================= Finestra aggiungi / modifica ================= */
const dlg = $('dlg');
const form = {
  audio: $('f-audio'), audioInfo: $('f-audio-info'), name: $('f-name'),
  emoji: $('f-emoji'), image: $('f-image'), preview: $('f-preview'),
  imageClear: $('f-image-clear'), error: $('f-error'), del: $('f-delete'),
  save: $('f-save'), volume: $('f-volume'), volumeOut: $('f-volume-out'),
  loop: $('f-loop'), test: $('f-test'),
};
let editing = null;      // id del suono in modifica, null se nuovo
let chosenColor = COLORS[0];
let newImage;            // undefined = non cambiata, null = rimossa, Blob = nuova
let newBuffer = null;    // audio nuovo già decodificato
let previewUrl = null;

function buildSwatches() {
  const box = $('swatches');
  box.innerHTML = '';
  for (const c of COLORS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.style.background = c;
    b.dataset.color = c;
    b.setAttribute('aria-label', 'Colore ' + c);
    b.addEventListener('click', () => selectColor(c));
    box.appendChild(b);
  }
  const custom = document.createElement('label');
  custom.className = 'swatch swatch-custom';
  custom.title = 'Altro colore';
  const input = document.createElement('input');
  input.type = 'color';
  input.id = 'f-color-custom';
  input.addEventListener('input', () => selectColor(input.value));
  custom.appendChild(input);
  box.appendChild(custom);
}

function selectColor(c) {
  chosenColor = c;
  document.querySelectorAll('.swatch').forEach(s => {
    const match = s.dataset.color === c ||
      (s.classList.contains('swatch-custom') && !COLORS.includes(c));
    s.classList.toggle('selected', match);
  });
  if (!COLORS.includes(c)) $('f-color-custom').value = c;
  updatePreview();
}

function updatePreview() {
  form.preview.innerHTML = '';
  form.preview.style.background = chosenColor;
  let url = null;
  if (newImage instanceof Blob) {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(newImage);
    url = previewUrl;
  } else if (newImage === undefined && editing) {
    url = imgUrls.get(editing);
  }
  if (url) {
    const img = document.createElement('img');
    img.src = url;
    img.alt = '';
    form.preview.appendChild(img);
  } else {
    form.preview.textContent = form.emoji.value.trim() || '🔊';
  }
  form.imageClear.hidden = !url;
}

function updateVolumeLabel() {
  form.volumeOut.textContent = form.volume.value + '%';
}

function showError(msg) {
  form.error.textContent = msg;
  form.error.hidden = !msg;
}

function openDialog(id = null) {
  stopAll();
  editing = id;
  newImage = undefined;
  newBuffer = null;
  showError('');
  form.audio.value = '';
  form.image.value = '';
  form.audioInfo.textContent = '';
  const s = id ? byId(id) : null;

  $('dlg-title').textContent = s ? 'Modifica suono' : 'Aggiungi suono';
  $('f-audio-label').textContent = s ? 'Cambia file audio (facoltativo)' : 'File audio (mp3, wav, m4a)';
  form.name.value = s ? s.name : '';
  form.emoji.value = s ? (s.emoji || '') : '';
  form.volume.value = Math.round((s ? (s.volume ?? 1) : 1) * 100);
  form.loop.checked = s ? !!s.loop : false;
  updateVolumeLabel();
  form.del.hidden = !s;
  selectColor(s ? s.color : COLORS[sounds.length % COLORS.length]);

  dlg.showModal();
}

function closeDialog() {
  stopAll();
  dlg.close();
  if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
}

// Ritaglia l'immagine a quadrato e la riduce, così occupa poco spazio.
function shrinkImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      const size = Math.min(MAX_IMAGE_SIZE, side);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      canvas.getContext('2d').drawImage(img,
        (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side,
        0, 0, size, size);
      URL.revokeObjectURL(url);
      canvas.toBlob(b => b ? resolve(b) : reject(new Error('immagine')), 'image/jpeg', 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('immagine')); };
    img.src = url;
  });
}

form.audio.addEventListener('change', async () => {
  showError('');
  newBuffer = null;
  form.audioInfo.textContent = '';
  const file = form.audio.files[0];
  if (!file) return;
  // Se il nome è vuoto, propone il nome del file (senza estensione)
  if (!form.name.value.trim()) form.name.value = file.name.replace(/\.[^.]+$/, '').slice(0, 40);
  form.audioInfo.textContent = 'Lettura del file…';
  try {
    newBuffer = await decode(file);
    const d = Math.round(newBuffer.duration * 10) / 10;
    const mb = (file.size / 1024 / 1024).toFixed(1);
    form.audioInfo.textContent = `Durata: ${d} s · ${mb} MB` + (d > 10.5 ? ' · un po\' lungo, ma va bene' : '');
  } catch {
    form.audioInfo.textContent = '';
    showError('Questo browser non riesce a leggere il file audio. Prova con un mp3.');
    form.audio.value = '';
  }
});

form.volume.addEventListener('input', updateVolumeLabel);

// "Prova": ascolta il suono con il volume e il loop scelti, prima di salvare
form.test.addEventListener('click', async () => {
  if (ctx.state !== 'running') ctx.resume();
  if (current && current.id === '__test') return stopAll();
  stopAll();
  const token = playToken;
  let buffer = newBuffer;
  if (!buffer && editing) { try { buffer = await buffers.get(editing); } catch {} }
  if (!buffer) return showError('Scegli prima un file audio.');
  if (token !== playToken) return;
  startBuffer('__test', buffer, form.volume.value / 100, form.loop.checked);
});

form.image.addEventListener('change', async () => {
  const file = form.image.files[0];
  if (!file) return;
  try {
    newImage = await shrinkImage(file);
    updatePreview();
  } catch {
    showError('Impossibile leggere questa immagine.');
    form.image.value = '';
  }
});

form.imageClear.addEventListener('click', () => {
  newImage = null;
  form.image.value = '';
  updatePreview();
});

form.emoji.addEventListener('input', updatePreview);

$('form').addEventListener('submit', async e => {
  e.preventDefault();
  showError('');
  const name = form.name.value.trim();
  const file = form.audio.files[0];
  if (!editing && !(file && newBuffer)) return showError('Scegli un file audio.');
  if (!name) return showError('Scrivi un nome.');

  const old = editing ? byId(editing) : null;
  const sound = {
    id: old ? old.id : (Date.now().toString(36) + Math.random().toString(36).slice(2, 7)),
    name,
    color: chosenColor,
    emoji: form.emoji.value.trim(),
    audio: (file && newBuffer) ? file : old.audio,
    image: newImage === undefined ? (old ? old.image : null) : newImage,
    order: old ? old.order : nextOrder(),
    volume: form.volume.value / 100,
    loop: form.loop.checked,
  };

  form.save.disabled = true;
  try {
    await DB.put(sound);
  } catch (err) {
    form.save.disabled = false;
    return showError(err && err.name === 'QuotaExceededError'
      ? 'Spazio esaurito: elimina qualche suono e riprova.'
      : 'Salvataggio non riuscito: ' + (err && err.message || 'errore sconosciuto'));
  }
  form.save.disabled = false;

  sounds = sounds.filter(x => x.id !== sound.id).concat(sound);
  const keepBuffer = !(file && newBuffer) && buffers.get(sound.id);
  loadSound(sound);
  if (file && newBuffer) buffers.set(sound.id, Promise.resolve(newBuffer));
  else if (keepBuffer) buffers.set(sound.id, keepBuffer);
  render();
  closeDialog();
  toast(old ? 'Modifiche salvate' : 'Suono aggiunto');
});

function nextOrder() {
  return sounds.reduce((m, s) => Math.max(m, s.order), -1) + 1;
}

form.del.addEventListener('click', async () => {
  const s = byId(editing);
  if (!s || !confirm(`Eliminare "${s.name}"?`)) return;
  await DB.remove(s.id);
  unloadSound(s.id);
  sounds = sounds.filter(x => x.id !== s.id);
  render();
  closeDialog();
  toast('Suono eliminato');
});

$('f-cancel').addEventListener('click', closeDialog);

/* ================= Esporta / importa ================= */
function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

async function dataURLToBlob(url) {
  const [head, data] = url.split(',');
  const type = (head.match(/^data:([^;]+)/) || [])[1] || 'application/octet-stream';
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

async function exportAll() {
  if (!sounds.length) return toast('Non ci sono suoni da esportare');
  toast('Preparo il file…');
  const list = [];
  for (const s of [...sounds].sort((a, b) => a.order - b.order)) {
    list.push({
      id: s.id, name: s.name, color: s.color, emoji: s.emoji, order: s.order,
      volume: s.volume ?? 1, loop: !!s.loop,
      audio: await blobToDataURL(s.audio),
      image: s.image ? await blobToDataURL(s.image) : null,
    });
  }
  const json = JSON.stringify({ app: 'soundboard', version: 2, exported: new Date().toISOString(), sounds: list });
  const blob = new Blob([json], { type: 'application/json' });
  const date = new Date().toISOString().slice(0, 10);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `soundboard-${date}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  toast(`Esportati ${list.length} suoni`);
}

async function importFile(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { data = null; }
  if (!data || data.app !== 'soundboard' || !Array.isArray(data.sounds)) {
    return toast('Questo non è un file di backup della Soundboard');
  }
  if (!confirm(`Importare ${data.sounds.length} suoni? I suoni che hai già restano; se uno era già stato importato prima, viene aggiornato.`)) return;
  let order = nextOrder();
  const added = [];
  const incoming = data.sounds.filter(Boolean).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  for (const x of incoming) {
    if (!x || !x.audio) continue;
    const old = byId(x.id);
    added.push({
      id: x.id || (Date.now().toString(36) + Math.random().toString(36).slice(2, 7)),
      name: String(x.name || 'Suono').slice(0, 40),
      color: x.color || COLORS[0],
      emoji: x.emoji || '',
      order: old ? old.order : order++,
      volume: typeof x.volume === 'number' ? x.volume : 1,
      loop: !!x.loop,
      audio: await dataURLToBlob(x.audio),
      image: x.image ? await dataURLToBlob(x.image) : null,
    });
  }
  try {
    await DB.putMany(added);
  } catch (err) {
    return toast(err && err.name === 'QuotaExceededError' ? 'Spazio esaurito' : 'Importazione non riuscita');
  }
  const ids = new Set(added.map(s => s.id));
  sounds = sounds.filter(s => !ids.has(s.id)).concat(added);
  added.forEach(loadSound);
  render();
  toast(`Importati ${added.length} suoni`);
}

/* ================= Finestra "Altro" e installazione ================= */
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let installPrompt = null;

window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  installPrompt = e;
  renderInstallBox();
});

function renderInstallBox() {
  const box = $('install-box');
  if (isStandalone) {
    box.innerHTML = '<p class="muted">✅ Stai già usando la Soundboard come app.</p>';
  } else if (location.protocol === 'file:') {
    box.innerHTML = '<p class="muted">Per installarla apri la versione online (il link di GitHub Pages).</p>';
  } else if (isIOS) {
    box.innerHTML = '<ol><li>Apri questa pagina in <strong>Safari</strong></li>' +
      '<li>Tocca il tasto <strong>Condividi</strong> (il quadrato con la freccia ⬆️)</li>' +
      '<li>Scegli <strong>Aggiungi alla schermata Home</strong> e poi <strong>Aggiungi</strong></li></ol>' +
      '<p class="muted">Attenzione: l\'app sulla Home ha un salvataggio suo, separato da Safari. Aggiungi i suoni dall\'app (o importa un backup).</p>';
  } else if (installPrompt) {
    box.innerHTML = '';
    const b = document.createElement('button');
    b.className = 'btn btn-primary';
    b.type = 'button';
    b.textContent = '📲 Installa app';
    b.addEventListener('click', async () => {
      installPrompt.prompt();
      await installPrompt.userChoice;
      installPrompt = null;
      renderInstallBox();
    });
    box.appendChild(b);
  } else {
    box.innerHTML = '<p class="muted">In Chrome: menu ⋮ → <strong>Trasmetti, salva e condividi</strong> → <strong>Installa pagina come app</strong>.</p>';
  }
}

/* ================= Messaggi ================= */
let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2500);
}

/* ================= Avvio ================= */
async function start() {
  buildSwatches();
  renderInstallBox();
  $('btn-add').addEventListener('click', () => { setEditMode(false); openDialog(); });
  $('btn-edit').addEventListener('click', () => setEditMode(!editMode));
  $('btn-stop').addEventListener('click', stopAll);
  $('btn-more').addEventListener('click', () => { stopAll(); $('more').showModal(); });
  $('more-close').addEventListener('click', () => $('more').close());
  $('btn-export').addEventListener('click', exportAll);
  $('btn-import').addEventListener('click', () => $('f-import').click());
  $('f-import').addEventListener('change', async () => {
    const f = $('f-import').files[0];
    $('f-import').value = '';
    if (!f) return;
    $('more').close();
    await importFile(f);
  });

  if (!('indexedDB' in window)) {
    toast('Questo browser non può salvare i suoni');
    return;
  }
  try {
    await DB.open();
    sounds = await DB.getAll();
    // i suoni della v1 non hanno un ordine numerico 0,1,2…: lo normalizzo
    sounds.sort((a, b) => a.order - b.order).forEach((s, i) => { s.order = i; });
    sounds.forEach(loadSound);
  } catch (err) {
    toast('Impossibile aprire il salvataggio: ' + (err && err.message || err));
  }
  render();

  // Chiede al browser di non cancellare i dati quando lo spazio scarseggia
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  // Funzionamento offline (solo dalla versione online, non aprendo il file dal PC)
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

start();
