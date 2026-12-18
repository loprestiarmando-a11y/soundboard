/* Soundboard - JavaScript puro, nessuna libreria.
 * I suoni vengono salvati nel browser con IndexedDB (database "soundboard", archivio "sounds").
 * Ogni suono: { id, name, color, emoji, audio (Blob), image (Blob|null), order }
 */
'use strict';

const COLORS = ['#ff4f5e', '#ff8a3d', '#ffd23f', '#4cd964', '#2ec4b6',
                '#4f8cff', '#8e5cff', '#ff5cc8', '#8d6e63', '#607d8b'];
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
  remove(id) { return this.run('readwrite', s => s.delete(id)); },
};

/* ================= Stato ================= */
let sounds = [];                 // elenco suoni caricati
const players = new Map();       // id -> { audio, url, imgUrl }
let editMode = false;

const $ = id => document.getElementById(id);
const grid = $('grid');

/* ================= Riproduzione ================= */
function stopAll() {
  for (const p of players.values()) {
    p.audio.pause();
    p.audio.currentTime = 0;
  }
  document.querySelectorAll('.tile.playing').forEach(t => t.classList.remove('playing'));
}

function play(id) {
  const p = players.get(id);
  if (!p) return;
  stopAll();                      // un solo suono alla volta
  p.audio.currentTime = 0;        // se stava già suonando, riparte dall'inizio
  const tile = grid.querySelector(`[data-id="${id}"]`);
  if (tile) tile.classList.add('playing');
  p.audio.play().catch(err => {
    if (tile) tile.classList.remove('playing');
    if (err.name !== 'AbortError') toast('Impossibile riprodurre questo file audio');
  });
}

function makePlayer(sound) {
  freePlayer(sound.id);
  const url = URL.createObjectURL(sound.audio);
  const audio = new Audio();
  audio.preload = 'auto';
  audio.src = url;
  audio.addEventListener('ended', () => {
    const tile = grid.querySelector(`[data-id="${sound.id}"]`);
    if (tile) tile.classList.remove('playing');
  });
  const imgUrl = sound.image ? URL.createObjectURL(sound.image) : null;
  players.set(sound.id, { audio, url, imgUrl });
}

function freePlayer(id) {
  const p = players.get(id);
  if (!p) return;
  p.audio.pause();
  URL.revokeObjectURL(p.url);
  if (p.imgUrl) URL.revokeObjectURL(p.imgUrl);
  players.delete(id);
}

/* ================= Disegno della griglia ================= */
function render() {
  grid.innerHTML = '';
  sounds.sort((a, b) => a.order - b.order);
  for (const s of sounds) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tile';
    btn.dataset.id = s.id;
    btn.setAttribute('aria-label', s.name);

    const circle = document.createElement('span');
    circle.className = 'tile-circle';
    circle.style.background = s.color;
    const p = players.get(s.id);
    if (p && p.imgUrl) {
      const img = document.createElement('img');
      img.src = p.imgUrl;
      img.alt = '';
      img.draggable = false;
      circle.appendChild(img);
    } else {
      circle.textContent = s.emoji || '🔊';
    }

    const name = document.createElement('span');
    name.className = 'tile-name';
    name.textContent = s.name;

    btn.append(circle, name);
    btn.addEventListener('click', () => editMode ? openDialog(s.id) : play(s.id));
    grid.appendChild(btn);
  }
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

/* ================= Finestra aggiungi / modifica ================= */
const dlg = $('dlg');
const form = {
  audio: $('f-audio'), audioInfo: $('f-audio-info'), name: $('f-name'),
  emoji: $('f-emoji'), image: $('f-image'), preview: $('f-preview'),
  imageClear: $('f-image-clear'), error: $('f-error'), del: $('f-delete'),
  save: $('f-save'),
};
let editing = null;      // id del suono in modifica, null se nuovo
let chosenColor = COLORS[0];
let newImage;            // undefined = non cambiata, null = rimossa, Blob = nuova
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
    const p = players.get(editing);
    url = p && p.imgUrl;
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

function showError(msg) {
  form.error.textContent = msg;
  form.error.hidden = !msg;
}

function openDialog(id = null) {
  editing = id;
  newImage = undefined;
  showError('');
  form.audio.value = '';
  form.image.value = '';
  form.audioInfo.textContent = '';
  const s = id ? sounds.find(x => x.id === id) : null;

  $('dlg-title').textContent = s ? 'Modifica suono' : 'Aggiungi suono';
  form.audio.previousElementSibling.textContent =
    s ? 'Cambia file audio (facoltativo)' : 'File audio (mp3, wav, m4a)';
  form.name.value = s ? s.name : '';
  form.emoji.value = s ? (s.emoji || '') : '';
  form.del.hidden = !s;
  selectColor(s ? s.color : COLORS[sounds.length % COLORS.length]);

  dlg.showModal();
}

function closeDialog() {
  dlg.close();
  if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
}

// Legge la durata del file audio; se il browser non riesce a leggerlo, il file non è valido.
function checkAudio(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const a = new Audio();
    a.preload = 'metadata';
    a.onloadedmetadata = () => { URL.revokeObjectURL(url); resolve(a.duration); };
    a.onerror = () => { URL.revokeObjectURL(url); reject(new Error('formato')); };
    a.src = url;
  });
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
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img,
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
  const file = form.audio.files[0];
  form.audioInfo.textContent = '';
  if (!file) return;
  // Se il nome è vuoto, propone il nome del file (senza estensione)
  if (!form.name.value.trim()) form.name.value = file.name.replace(/\.[^.]+$/, '').slice(0, 40);
  try {
    const d = await checkAudio(file);
    const secs = isFinite(d) ? Math.round(d * 10) / 10 : '?';
    const mb = (file.size / 1024 / 1024).toFixed(1);
    form.audioInfo.textContent = `Durata: ${secs} s · ${mb} MB` +
      (d > 10.5 ? ' · un po\' lungo, ma va bene' : '');
  } catch {
    showError('Questo browser non riesce a leggere il file audio. Prova con un mp3.');
    form.audio.value = '';
  }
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
  if (!editing && !file) return showError('Scegli un file audio.');
  if (!name) return showError('Scrivi un nome.');

  const old = editing ? sounds.find(x => x.id === editing) : null;
  const sound = {
    id: old ? old.id : (Date.now().toString(36) + Math.random().toString(36).slice(2, 7)),
    name,
    color: chosenColor,
    emoji: form.emoji.value.trim(),
    audio: file || old.audio,
    image: newImage === undefined ? (old ? old.image : null) : newImage,
    order: old ? old.order : Date.now(),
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
  makePlayer(sound);
  render();
  closeDialog();
  toast(old ? 'Modifiche salvate' : 'Suono aggiunto');
});

form.del.addEventListener('click', async () => {
  const s = sounds.find(x => x.id === editing);
  if (!s || !confirm(`Eliminare "${s.name}"?`)) return;
  await DB.remove(s.id);
  freePlayer(s.id);
  sounds = sounds.filter(x => x.id !== s.id);
  render();
  closeDialog();
  toast('Suono eliminato');
});

$('f-cancel').addEventListener('click', closeDialog);

/* ================= Messaggi ================= */
let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2200);
}

/* ================= Avvio ================= */
async function start() {
  buildSwatches();
  $('btn-add').addEventListener('click', () => { setEditMode(false); openDialog(); });
  $('btn-edit').addEventListener('click', () => setEditMode(!editMode));
  $('btn-stop').addEventListener('click', stopAll);

  if (!('indexedDB' in window)) {
    toast('Questo browser non può salvare i suoni');
    return;
  }
  try {
    await DB.open();
    sounds = await DB.getAll();
    sounds.forEach(makePlayer);
  } catch (err) {
    toast('Impossibile aprire il salvataggio: ' + (err && err.message || err));
  }
  render();

  // Chiede al browser di non cancellare i dati quando lo spazio scarseggia
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}

start();
