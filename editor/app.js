/* ==========================================================================
   playlist.txt editor — write, bind songs to passages, preview, save
   ==========================================================================

   Adapted from the reader (../app.js). Differences:
     - songs come from the project (blob URLs), not from a server folder
     - tracks bind to a song id: tracks[ID] = { song, color }
     - every change autosaves to IndexedDB; "save" writes the project folder
       (Chromium) and "save as .zip" works everywhere — see project.js
   ========================================================================== */

const DEFAULTS_KEY = 'mixtape.editor.defaults';
const HAS_DIR_PICKER = typeof window.showDirectoryPicker === 'function';

const state = {
  mode: 'edit',
  project: null,
  audios: {},            // trackId -> Audio
  started: false,        // audio unlocked by a click on "preview"
  currentTopTrack: null,
  sourceMode: false,     // true = showing raw markdown textarea instead of rendered view
  busy: '',              // status text while saving/opening
  autosaveError: false,
};

let _draggingSong = null;     // song id mid-drag for playlist reorder
let _transportIndex = -1;     // index into songs() of the selected song
let _transportSong  = null;   // id of the selected song
let _transportPlaying = false;
let _transportPaused = false;   // paused mid-song; play resumes, scrolling hands back to the text
let _transportEl = null;        // the element the transport is playing
let _transportGeneration = 0; // incremented on stop/skip to cancel stale ended-handlers
let _transportAudio = null;   // ad-hoc Audio when the song has no text binding
let _suppressScrollStop = false;
let _imageRange = null;       // where "image" inserts after the file dialog returns

const meta  = () => state.project.meta;
const songs = () => state.project.meta.songs;
const songById = id => songs().find(s => s.id === id);
const songUrl = song => song && Project.urlFor(state.project, song.file);

/* ==========================================================================
   Turndown setup (HTML -> Markdown)
   ========================================================================== */

let _td = null;
function getTurndown() {
  if (_td) return _td;
  _td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '_',
  });

  // Preserve our tag spans verbatim
  _td.addRule('mixtapeSpans', {
    filter: (node) =>
      node.nodeName === 'SPAN' &&
      (node.hasAttribute('data-track') || node.hasAttribute('data-keyword')),
    replacement: (content, node) => {
      const attrs = Array.from(node.attributes)
        .filter(a => a.name.startsWith('data-'))
        .map(a => `${a.name}="${escapeAttr(a.value)}"`)
        .join(' ');
      return `<span ${attrs}>${content}</span>`;
    },
  });

  // Preserve <img> with class/style as raw HTML
  _td.addRule('imgKeep', {
    filter: (node) =>
      node.nodeName === 'IMG' &&
      (node.className || (node.style && node.style.cssText)),
    replacement: (_, node) => node.outerHTML,
  });

  return _td;
}

/* ==========================================================================
   Boot
   ========================================================================== */

async function boot() {
  setupProjectActions();
  setupExportMenu();
  setupModeToggle();
  setupEditor();
  setupSidebarDrop();
  setupFormatButtons();
  setupKeywordButton();
  setupUnlinkButton();
  setupImageButton();
  setupSourceToggle();
  setupSettingsPanel();
  setupTransport();
  window.addEventListener('scroll', () => {
    if ((_transportPlaying || _transportPaused) && !_suppressScrollStop) stopTransport();
    scheduleScroll();
  }, { passive: true });
  window.addEventListener('resize', scheduleScroll);
  document.getElementById('sidebar').addEventListener('scroll', scheduleScroll, { passive: true });

  let restored = null;
  try { restored = await Project.restore(loadDefaults()); }
  catch (e) { console.warn('autosave restore failed', e); state.autosaveError = true; }
  if (restored) loadProject(restored);
  else showWelcome(true);
}

function loadDefaults() {
  const def = { fadeBuffer: 50, fontBody: 19, fontH1: 32, fontH2: 24, fontFamily: Fonts.DEFAULT, ...DEFAULT_COLORS };
  try { return { ...def, ...JSON.parse(localStorage.getItem(DEFAULTS_KEY) || '{}') }; }
  catch { return def; }
}

function showWelcome(show) {
  document.getElementById('welcome').classList.toggle('hidden', !show);
}

/* Swap in a project and render everything */
function loadProject(p) {
  if (_transportPlaying || _transportPaused) stopTransport();
  Object.values(state.audios).forEach(a => a.pause());
  state.audios = {};
  _transportIndex = -1;
  _transportSong = null;
  if (state.project && state.project !== p) Project.revokeUrls(state.project);
  if (state.sourceMode) toggleSourceMode(false);

  state.project = p;
  showWelcome(false);
  setMode('edit');
  renderHeader();
  renderPlaylist();
  renderText();
  applyDocStyle();
  syncSettingsInputs();
  updateStatus();
  window.scrollTo(0, 0);
}

/* ==========================================================================
   Autosave + status
   ========================================================================== */

const persistSoon = debounce(persistNow, 400);

function markDirty() {
  state.project.dirty = true;
  updateStatus();
  persistSoon();
}

async function persistNow() {
  if (!state.project) return;
  try {
    await Project.autosave(state.project);
    if (state.autosaveError) { state.autosaveError = false; updateStatus(); }
  } catch (e) {
    console.warn('autosave failed', e);
    state.autosaveError = true;
    updateStatus();
  }
}

// Stores a file in the project + browser storage, flagging (not throwing) on quota errors
async function storeFile(path, blob) {
  try { await Project.putFile(state.project, path, blob); }
  catch (e) {
    console.warn('could not autosave file', path, e);
    state.project.files.set(path, blob);
    state.autosaveError = true;
  }
}

function setBusy(text) {
  state.busy = text;
  updateStatus();
}

function updateStatus() {
  const el = document.getElementById('save-status');
  const p = state.project;
  el.classList.remove('dirty', 'error');
  if (!p) { el.textContent = ''; return; }
  if (state.busy) {
    el.textContent = state.busy;
  } else if (state.autosaveError) {
    el.textContent = "this browser couldn't keep a backup copy — save to a folder or .zip soon";
    el.classList.add('error');
  } else if (p.dirty) {
    el.textContent = 'unsaved changes · backed up in this browser';
    el.classList.add('dirty');
  } else if (p.dirName) {
    el.textContent = `saved · ${p.dirName}`;
  } else {
    el.textContent = 'backed up in this browser';
  }
  const save = document.getElementById('btn-save');
  save.hidden = !HAS_DIR_PICKER;
  save.textContent = p.dirHandle ? 'save' : 'save to folder…';
  save.title = p.dirHandle
    ? `save into the folder "${p.dirName}"`
    : 'choose a folder to save this playlist into';
  document.querySelectorAll('.bar-actions button').forEach(b => { b.disabled = !!state.busy; });
}

/* ==========================================================================
   New / open / save
   ========================================================================== */

function setupProjectActions() {
  const actions = {
    'new': newProject,
    'open-folder': openFolder,
    'open-zip': () => document.getElementById('input-zip').click(),
    'save': saveToFolder,
    'save-zip': saveZip,
    'export-single': () => exportShare('single'),
    'export-web': () => exportShare('web'),
  };
  document.querySelectorAll('[data-action]').forEach(btn => {
    btn.addEventListener('click', () => actions[btn.dataset.action]());
  });

  document.getElementById('input-folder').addEventListener('change', async e => {
    const list = [...e.target.files]; // copy: clearing the input empties its FileList
    e.target.value = '';
    if (list.length) await openEntries(() => Project.entriesFromFileList(list), list[0].webkitRelativePath.split('/')[0]);
  });
  document.getElementById('input-zip').addEventListener('change', async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) await openEntries(() => Project.entriesFromZip(file), null, file.name);
  });

  document.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (state.project && !state.busy) (HAS_DIR_PICKER ? saveToFolder : saveZip)();
    }
  });
}

/* --------------------------------------------------------------------------
   Export for sharing (reader-only pages, see export.js)
   -------------------------------------------------------------------------- */

function setupExportMenu() {
  const btn = document.getElementById('btn-export');
  const menu = document.getElementById('export-menu');
  const close = () => { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
  btn.addEventListener('click', e => {
    e.stopPropagation();
    if (!menu.hidden) { close(); return; }
    const mb = n => n < 1e6 ? '< 1 MB' : `~${Math.round(n / 1e6)} MB`;
    menu.querySelectorAll('.export-size').forEach(el => { el.textContent = mb(Exporter.estimate(state.project, el.dataset.kind)); });
    menu.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
  });
  menu.addEventListener('click', e => { if (e.target.closest('button')) close(); });
  document.addEventListener('click', e => { if (!e.target.closest('.export-wrap')) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
}

async function exportShare(kind) {
  const p = state.project;
  flushEdits();
  setBusy('exporting…');
  try {
    const result = await (kind === 'single' ? Exporter.singleFile : Exporter.webFolder)(p, msg => setBusy(msg));
    downloadBlob(result.name, result.blob);
    setBusy('');
    if (result.failed.length) {
      alert(`Exported, but ${result.failed.length} song${result.failed.length > 1 ? 's' : ''} couldn't be read and ${result.failed.length > 1 ? 'were' : 'was'} left out:\n\n` +
        result.failed.map(f => '  • ' + f.replace(/^songs\//, '')).join('\n') +
        '\n\nRemove and re-add them in the playlist, then export again.');
    }
  } catch (e) {
    setBusy('');
    alert(`Export failed: ${e.message || e}`);
  }
}

function confirmReplace() {
  if (!state.project || !state.project.dirty) return true;
  return confirm('The current playlist has unsaved changes. Replace it anyway?\n\n(Save it to a folder or .zip first if you want to keep it.)');
}

async function newProject() {
  if (!confirmReplace()) return;
  const p = Project.create(loadDefaults());
  loadProject(p);
  try { await Project.replaceAutosave(p); }
  catch (e) { console.warn(e); state.autosaveError = true; updateStatus(); }
}

async function openFolder() {
  if (!HAS_DIR_PICKER) { document.getElementById('input-folder').click(); return; }
  if (!confirmReplace()) return;
  let dir;
  try { dir = await window.showDirectoryPicker({ id: 'mixtape', mode: 'readwrite' }); }
  catch { return; } // cancelled
  await openEntries(() => Project.entriesFromDirHandle(dir), dir.name, null, dir, true);
}

async function openEntries(read, dirName, zipName, dirHandle = null, confirmed = false) {
  if (!confirmed && !confirmReplace()) return;
  setBusy('opening…');
  let p;
  try {
    p = await Project.fromEntries(await read(), loadDefaults());
  } catch (e) {
    setBusy('');
    alert(e.message || String(e));
    return;
  }
  p.dirHandle = dirHandle;
  p.dirName = dirHandle ? dirName : '';
  // From a zip (or a folder we can't write back to) every file still needs saving somewhere
  if (!dirHandle) p.pending = new Set(p.files.keys());
  if (!p.meta.title) p.meta.title = dirName || (zipName || '').replace(/\.zip$/i, '') || 'Untitled playlist';
  state.busy = '';
  loadProject(p);
  try {
    await Project.replaceAutosave(p, (i, n) => setBusy(`making a backup copy in this browser… ${i + 1}/${n}`));
    state.autosaveError = false;
  } catch (e) {
    console.warn(e);
    state.autosaveError = true;
  }
  setBusy('');
}

async function saveToFolder() {
  const p = state.project;
  flushEdits();
  let dir = p.dirHandle;
  if (dir) {
    // Permission is lost on reload; asking requires this click
    try {
      if ((await dir.requestPermission({ mode: 'readwrite' })) !== 'granted') dir = null;
    } catch { dir = null; }
  }
  if (!dir) {
    let picked;
    try { picked = await window.showDirectoryPicker({ id: 'mixtape', mode: 'readwrite' }); }
    catch { return; }
    // Don't spill project files into a folder full of other things
    if (await Project.isProjectDirOrEmpty(picked)) {
      dir = picked;
    } else {
      const name = Project.slug(p.meta.title) || 'playlist';
      dir = await picked.getDirectoryHandle(name, { create: true });
    }
  }
  let result;
  try {
    result = await Project.writeToDir(dir, p, (i, n) => setBusy(`saving… ${i + 1}/${n}`));
  } catch (e) {
    setBusy('');
    alert(`Saving failed: ${e.message || e}`);
    return;
  }
  p.dirHandle = dir;
  p.dirName = dir.name;
  p.dirty = result.failed.length > 0;
  setBusy('');
  afterFileCheck(result);
  persistNow();
}

// After a save: play adopted files from now on, flag and explain unreadable ones
function afterFileCheck({ adopted, failed }) {
  state.unreadable = new Set(failed);
  if (adopted.length) {
    Object.values(state.audios).forEach(a => a.pause());
    state.audios = {};
    if (_transportPlaying || _transportPaused) stopTransport();
    renderText(); // new blob URLs for audio and images
  }
  renderPlaylist();
  const names = paths => paths.map(path => '  • ' + path.replace(/^(songs|images)\//, '')).join('\n');
  if (failed.length) {
    alert(`Saved, except for ${failed.length} file${failed.length > 1 ? 's' : ''} that couldn't be read:\n\n${names(failed)}\n\n` +
      'The original was changed, moved or deleted after it was added, and there is no copy in this browser. ' +
      'Remove it from the playlist and add it again, then save.');
  } else if (adopted.length) {
    setBusy('');
    const el = document.getElementById('save-status');
    el.textContent = `saved · using your newer ${adopted.length > 1 ? adopted.length + ' files' : adopted[0].replace(/^(songs|images)\//, '')} from the folder`;
    setTimeout(updateStatus, 6000);
  }
}

async function saveZip() {
  const p = state.project;
  flushEdits();
  setBusy('making .zip…');
  try {
    const result = await Project.toZip(p, pct => setBusy(`making .zip… ${Math.round(pct)}%`));
    downloadBlob(`${Project.slug(p.meta.title) || 'playlist'}.zip`, result.blob);
    if (!p.dirHandle && !result.failed.length) p.dirty = false;
    setBusy('');
    afterFileCheck(result);
  } catch (e) {
    setBusy('');
    alert(`Making the .zip failed: ${e.message || e}`);
  }
  persistNow();
}

// Make sure the latest typing is in project.text before saving
function flushEdits() {
  if (state.sourceMode) {
    state.project.text = document.getElementById('source-editor').value;
  } else if (state.mode === 'edit') {
    afterEdit();
  }
}

/* ==========================================================================
   Header
   ========================================================================== */

function renderHeader() {
  const title = meta().title || 'Untitled playlist';
  document.title = `${title} — playlist.txt`;
  document.getElementById('project-title').textContent = title;
}

/* ==========================================================================
   Playlist
   ========================================================================== */

function renderPlaylist() {
  const ol = document.getElementById('playlist');
  ol.innerHTML = '';
  if (songs().length === 0) {
    const li = document.createElement('li');
    li.className = 'playlist-empty';
    li.textContent = 'no songs yet';
    ol.appendChild(li);
    return;
  }
  songs().forEach((song, i) => {
    const li = document.createElement('li');
    li.className = 'playlist-item';
    li.dataset.song = song.id;
    li.draggable = true;
    li.classList.toggle('missing', !state.project.files.has(song.file) || !!state.unreadable?.has(song.file));
    li.innerHTML = `
      <div class="song-line">
        <span class="song-num">${String(i + 1).padStart(2, '0')}</span>
        <span class="song-title" data-field="title">${escapeHtml(song.title || 'untitled')}</span>
      </div>
      <div class="song-artist" data-field="artist">${escapeHtml(song.artist || '—')}</div>
      <button class="song-remove" title="remove from this playlist">×</button>
    `;

    // Drag start — used both for "assign to text" and "reorder within playlist"
    li.addEventListener('dragstart', e => {
      e.dataTransfer.setData('application/x-mixtape-song', song.id);
      e.dataTransfer.effectAllowed = 'copyMove';
      _draggingSong = song.id;
      // Delay adding the class so the drag ghost renders before opacity drops
      setTimeout(() => li.classList.add('dragging'), 0);
    });

    li.addEventListener('dragend', () => {
      _draggingSong = null;
      li.classList.remove('dragging');
      clearPlaylistDragState();
    });

    // Reorder: only active when another playlist item is being dragged in edit mode
    li.addEventListener('dragover', e => {
      if (state.mode !== 'edit' || !_draggingSong || _draggingSong === song.id) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      clearPlaylistDragState();
      const rect = li.getBoundingClientRect();
      li.classList.add(e.clientY < rect.top + rect.height / 2 ? 'drag-before' : 'drag-after');
    });

    li.addEventListener('dragleave', e => {
      if (!li.contains(e.relatedTarget)) {
        li.classList.remove('drag-before', 'drag-after');
      }
    });

    li.addEventListener('drop', e => {
      if (state.mode !== 'edit' || !_draggingSong || _draggingSong === song.id) return;
      e.preventDefault();
      e.stopPropagation(); // don't let this bubble to the sidebar file-drop handler
      const rect = li.getBoundingClientRect();
      const insertBefore = e.clientY < rect.top + rect.height / 2;
      clearPlaylistDragState();
      reorderSongs(_draggingSong, song.id, insertBefore);
    });

    li.addEventListener('click', () => {
      if (state.mode !== 'view') return;
      selectPlaylistItem(i);
      playTransport();
    });

    li.querySelectorAll('[data-field]').forEach(el => {
      el.addEventListener('dblclick', () => {
        if (state.mode === 'edit') editSongField(li, el, song);
      });
    });

    li.querySelector('.song-remove').addEventListener('click', e => {
      e.stopPropagation();
      removeSong(song.id);
    });

    ol.appendChild(li);
  });
  // Restore selected highlight and sync index after re-render (e.g. after reorder)
  if (_transportSong) {
    _transportIndex = songs().findIndex(s => s.id === _transportSong);
    ol.querySelectorAll('.playlist-item').forEach(li => {
      li.classList.toggle('selected', li.dataset.song === _transportSong);
    });
  }
  refreshPlaylistColors();
}

function clearPlaylistDragState() {
  document.querySelectorAll('.playlist-item').forEach(el =>
    el.classList.remove('drag-before', 'drag-after')
  );
}

function reorderSongs(fromId, targetId, insertBefore) {
  const list = songs();
  const fromIdx = list.findIndex(s => s.id === fromId);
  if (fromIdx === -1) return;
  const [moved] = list.splice(fromIdx, 1);
  const toIdx = list.findIndex(s => s.id === targetId);
  if (toIdx === -1) list.push(moved);
  else list.splice(insertBefore ? toIdx : toIdx + 1, 0, moved);
  markDirty();
  renderPlaylist();
}

function refreshPlaylistColors() {
  const bySong = {};
  Object.entries(meta().tracks).forEach(([id, t]) => {
    if (!t.song) return;
    (bySong[t.song] = bySong[t.song] || []).push({ id, color: t.color });
  });
  document.querySelectorAll('.playlist-item').forEach(li => {
    const refs = bySong[li.dataset.song] || [];
    li.classList.toggle('linked', refs.length > 0);
    if (refs.length > 0) {
      li.style.setProperty('--track-color', refs[0].color);
    } else {
      li.style.removeProperty('--track-color');
    }
    li.dataset.trackIds = refs.map(r => r.id).join(',');
  });
}

function editSongField(li, el, song) {
  const field = el.dataset.field;
  const before = song[field] || '';
  li.draggable = false;
  el.contentEditable = 'true';
  el.textContent = before;
  el.focus();
  document.getSelection().selectAllChildren(el);

  const finish = commit => {
    el.removeEventListener('blur', onBlur);
    el.removeEventListener('keydown', onKey);
    el.contentEditable = 'false';
    li.draggable = true;
    const value = el.textContent.replace(/\s+/g, ' ').trim();
    if (commit && value !== before) {
      song[field] = value;
      markDirty();
      updateNowPlaying();
    }
    renderPlaylist();
  };
  const onBlur = () => finish(true);
  const onKey = e => {
    if (e.key === 'Enter') { e.preventDefault(); el.blur(); }
    if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  };
  el.addEventListener('blur', onBlur);
  el.addEventListener('keydown', onKey);
}

async function addSongFiles(fileList) {
  const files = [...fileList].filter(f => Project.AUDIO_RE.test(f.name) || f.type.startsWith('audio/'));
  if (!files.length) return;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    setBusy(`adding songs… ${i + 1}/${files.length}`);
    const path = Project.uniquePath(state.project, 'songs/', f.name);
    const tags = await Project.readTags(f);
    const fromName = Project.parseSongName(f.name);
    await storeFile(path, f);
    songs().push({
      id: Project.nextSongId(state.project),
      file: path,
      title: tags.title || fromName.title,
      artist: tags.artist || fromName.artist,
    });
  }
  setBusy('');
  // Ask the browser not to evict the backup copy under storage pressure
  navigator.storage?.persist?.().catch(() => {});
  renderPlaylist();
  markDirty();
}

function removeSong(id) {
  const song = songById(id);
  if (!song) return;
  if (state.sourceMode) toggleSourceMode(false);
  const trackIds = Object.keys(meta().tracks).filter(t => meta().tracks[t].song === id);
  const bound = document.querySelectorAll(trackIds.map(t => `#text [data-track="${cssEsc(t)}"]`).join(',') || 'x-none').length;
  const label = `"${song.title || 'untitled'}"`;
  const msg = bound
    ? `Remove ${label}? It's set to ${bound} passage${bound > 1 ? 's' : ''}; the text stays, the binding goes.`
    : `Remove ${label} from this playlist?`;
  if (!confirm(msg)) return;

  if (_transportSong === id) stopTransport();
  trackIds.forEach(t => {
    document.querySelectorAll(`#text [data-track="${cssEsc(t)}"]`).forEach(unwrapSpan);
    document.querySelectorAll(`#text [data-keyword="${cssEsc(t)}"]`).forEach(k => {
      k.dataset.keyword = '';
      k.style.removeProperty('--track-color');
    });
  });
  meta().songs = songs().filter(s => s.id !== id);
  if (!songs().some(s => s.file === song.file)) {
    Project.deleteFile(state.project, song.file).catch(() => {});
  }
  renderPlaylist();
  afterEdit();
}

/* Dropping audio files from the computer onto the sidebar adds them */
function setupSidebarDrop() {
  const sidebar = document.getElementById('sidebar');
  const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
  sidebar.addEventListener('dragover', e => {
    if (state.mode !== 'edit' || !hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    sidebar.classList.add('file-over');
  });
  sidebar.addEventListener('dragleave', e => {
    if (!sidebar.contains(e.relatedTarget)) sidebar.classList.remove('file-over');
  });
  sidebar.addEventListener('drop', e => {
    sidebar.classList.remove('file-over');
    if (state.mode !== 'edit' || !hasFiles(e)) return;
    e.preventDefault();
    addSongFiles(e.dataTransfer.files);
  });

  // Files dropped anywhere else shouldn't make the browser navigate away
  window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', e => { if (hasFiles(e)) e.preventDefault(); });

  const input = document.getElementById('input-songs');
  document.getElementById('btn-add-songs').addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const files = [...input.files];
    input.value = '';
    addSongFiles(files);
  });
}

/* ==========================================================================
   Text rendering
   ========================================================================== */

function renderText() {
  const container = document.getElementById('text');
  // Parse into an inert <template> so relative image paths are swapped for
  // blob URLs before the browser tries to fetch them. marked allows inline HTML.
  const tpl = document.createElement('template');
  tpl.innerHTML = marked.parse(state.project.text || '');
  resolveImages(tpl.content);
  const repaired = splitBlockSpans(tpl.content);
  container.replaceChildren(tpl.content);
  paintSpans();
  _renderedMd = domToMarkdown();
  if (repaired && state.mode === 'edit') {
    state.project.text = _renderedMd;
    markDirty();
  }
  setupAudio();
  applyEditorChrome();
  scheduleScroll();
}

// Relative image paths point into the project; show them via blob URLs and
// remember the original path so it goes back into the markdown unchanged
function resolveImages(root) {
  root.querySelectorAll('img').forEach(img => {
    const src = img.getAttribute('src');
    if (!Project.isRelative(src)) return;
    img.dataset.projectSrc = src;
    const url = Project.urlFor(state.project, src);
    if (url) img.src = url;
    else { img.removeAttribute('src'); img.alt = `missing image: ${src}`; img.classList.add('missing'); }
  });
}

// Older saves could have a passage span wrapped around whole paragraphs.
// Move the binding inside each paragraph instead. Returns true if it changed anything.
function splitBlockSpans(root) {
  let changed = false;
  root.querySelectorAll('[data-track], [data-keyword]').forEach(span => {
    if (!span.isConnected && !root.contains(span)) return;
    if (!span.querySelector(BLOCK_SEL)) return;
    span.querySelectorAll(BLOCK_SEL).forEach(block => {
      if (block.querySelector(BLOCK_SEL) || !block.textContent.trim()) return; // innermost, non-empty
      const inner = document.createElement('span');
      [...span.attributes].forEach(a => inner.setAttribute(a.name, a.value));
      while (block.firstChild) inner.appendChild(block.firstChild);
      block.appendChild(inner);
    });
    while (span.firstChild) span.parentNode.insertBefore(span.firstChild, span);
    span.remove();
    changed = true;
  });
  return changed;
}

function paintSpans() {
  document.querySelectorAll('#text [data-track]').forEach(span => {
    const t = meta().tracks[span.dataset.track];
    if (t && t.color) span.style.setProperty('--track-color', t.color);
    span.classList.add('tracked');
  });
  document.querySelectorAll('#text [data-keyword]').forEach(span => {
    const t = meta().tracks[span.dataset.keyword];
    if (t && t.color) span.style.setProperty('--track-color', t.color);
    else span.style.removeProperty('--track-color');
    span.classList.add('keyword');
  });
}

/* ==========================================================================
   Audio
   ========================================================================== */

function setupAudio() {
  const next = {};
  Object.entries(meta().tracks).forEach(([id, t]) => {
    const url = songUrl(songById(t.song));
    if (!url) return;
    const existing = state.audios[id];
    if (existing && existing.dataset.song === t.song) {
      next[id] = existing;
    } else {
      if (existing) existing.pause();
      const a = new Audio(url);
      a.loop = true;
      a.volume = 0;
      a.preload = 'metadata';
      a.dataset.song = t.song;
      next[id] = a;
    }
  });
  Object.entries(state.audios).forEach(([id, a]) => {
    if (next[id] !== a) a.pause();
  });
  state.audios = next;
}

let _rafPending = false;
function scheduleScroll() {
  if (_rafPending) return;
  _rafPending = true;
  requestAnimationFrame(() => {
    _rafPending = false;
    if (!state.project) return;
    updateAudio();
    updateKeywordLines();
  });
}

function updateAudio() {
  if (state.mode === 'edit') return;
  if (_transportPlaying || _transportPaused) { updateTransportVolumeBars(); return; }
  const vh = window.innerHeight;
  const fullThresh = vh * 0.17;
  // fadeBuffer 0→100 maps to vh * 0.20 → vh * 0.90 (default 50 = vh * 0.55)
  const fadeRange = vh * (0.20 + (meta().fadeBuffer / 100) * 0.70);

  const volByTrack = {};
  document.querySelectorAll('#text [data-track]').forEach(span => {
    const id = span.dataset.track;
    if (!state.audios[id]) return;
    const rect = span.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > vh) {
      if (volByTrack[id] === undefined) volByTrack[id] = 0;
      return;
    }
    const eTop = Math.max(rect.top, 0);
    const eBot = Math.min(rect.bottom, vh);
    const mid  = (eTop + eBot) / 2;
    const dist = Math.abs(mid - vh / 2);
    let v;
    if (dist <= fullThresh) v = 1;
    else if (dist >= fadeRange) v = 0;
    else v = 1 - (dist - fullThresh) / (fadeRange - fullThresh);
    volByTrack[id] = Math.max(volByTrack[id] || 0, v);
  });

  // Aggregate volume per song (multiple track IDs can share a song)
  const volBySong = {};
  let topTrack = null, topVol = 0;
  Object.entries(state.audios).forEach(([id, a]) => {
    const v = volByTrack[id] || 0;
    a.volume = clamp01(v) * 0.85;
    if (state.started) {
      if (v > 0.03 && a.paused) a.play().catch(() => {});
      else if (v <= 0.03 && !a.paused) a.pause();
    }
    if (v > topVol) { topVol = v; topTrack = id; }
    const song = meta().tracks[id]?.song;
    if (song) volBySong[song] = Math.max(volBySong[song] || 0, v);
  });

  updatePlaylistVolumes(volBySong);

  if (topTrack !== state.currentTopTrack) {
    state.currentTopTrack = topTrack;
    updateNowPlaying();
  }
}

function songLabel(song) {
  return `${song.title || 'untitled'}${song.artist ? ' — ' + song.artist : ''}`;
}

function updateNowPlaying() {
  const el = document.getElementById('now-playing');
  let song = null;
  if ((_transportPlaying || _transportPaused) && _transportSong) {
    song = songById(_transportSong);
  } else if (state.currentTopTrack) {
    song = songById(meta().tracks[state.currentTopTrack]?.song);
  }
  if (!song) { el.textContent = ''; return; }
  const label = songLabel(song);
  // Triple-spaced so the marquee feels continuous
  el.textContent = `now playing · ${label}    ·    ${label}    ·    ${label}    `;
  if (!_transportPlaying) {
    scrollPlaylistToSelected(document.querySelector(`.playlist-item[data-song="${cssEsc(song.id)}"]`));
  }
}

function updatePlaylistVolumes(volBySong) {
  document.querySelectorAll('.playlist-item').forEach(li => {
    const v = volBySong[li.dataset.song] || 0;
    li.style.setProperty('--vol', v.toFixed(3));
    li.classList.toggle('playing', v > 0.03);
  });
}

function clamp01(x) { return Math.max(0, Math.min(1, x)); }

/* ==========================================================================
   Keyword lines (SVG overlay)
   ========================================================================== */

function updateKeywordLines() {
  const svg = document.getElementById('overlay-svg');
  svg.setAttribute('width', window.innerWidth);
  svg.setAttribute('height', window.innerHeight);
  while (svg.firstChild) svg.removeChild(svg.firstChild);

  document.querySelectorAll('#text [data-keyword]').forEach(span => {
    const id = span.dataset.keyword;
    if (!id) return; // unlinked keyword — no line yet
    const t = meta().tracks[id];
    if (!t || !t.song) return;
    const r = span.getBoundingClientRect();
    if (r.bottom < 0 || r.top > window.innerHeight) return;

    const li = document.querySelector(`.playlist-item[data-song="${cssEsc(t.song)}"]`);
    if (!li) return;
    const liRect = li.getBoundingClientRect();

    const x1 = r.left;
    const y1 = (r.top + r.bottom) / 2;
    const x2 = liRect.right - 4;
    const y2 = (liRect.top + liRect.bottom) / 2;
    const mx = (x1 + x2) / 2;
    const d = `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;

    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', t.color || '#888');
    path.setAttribute('stroke-width', '1');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('opacity', '0.55');
    svg.appendChild(path);

    const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    dot.setAttribute('cx', x2);
    dot.setAttribute('cy', y2);
    dot.setAttribute('r', '2.5');
    dot.setAttribute('fill', t.color || '#888');
    dot.setAttribute('opacity', '0.8');
    svg.appendChild(dot);
  });
}

function cssEsc(s) {
  if (window.CSS && CSS.escape) return CSS.escape(s);
  return String(s).replace(/["\\]/g, '\\$&');
}

/* ==========================================================================
   Mode toggle (edit / preview)
   ========================================================================== */

function setupModeToggle() {
  document.getElementById('btn-view').addEventListener('click', () => {
    if (state.mode === 'view') return;
    setMode('view');
    unlockAudio();
  });
  document.getElementById('btn-edit').addEventListener('click', () => setMode('edit'));
  // Don't keep focus on these buttons, or Space would press them again instead of scrolling
  document.getElementById('mode-toggle').addEventListener('mousedown', e => e.preventDefault());
}

// Called from the "preview" click so autoplay rules let these elements play
function unlockAudio() {
  state.started = true;
  const tries = Object.values(state.audios).map(a =>
    a.play().then(() => { a.pause(); a.currentTime = 0; }).catch(() => {})
  );
  Promise.allSettled(tries).then(scheduleScroll);
}

function setMode(m) {
  if (m !== 'edit' && state.sourceMode) toggleSourceMode(false);
  if (m === 'view' && state.mode === 'edit' && state.project) afterEdit();

  state.mode = m;
  document.body.dataset.mode = m;
  document.getElementById('btn-view').classList.toggle('active', m === 'view');
  document.getElementById('btn-edit').classList.toggle('active', m === 'edit');

  const text = document.getElementById('text');
  text.contentEditable = m === 'edit';
  text.spellcheck = m === 'edit';

  if (m === 'edit') {
    if (_transportPlaying || _transportPaused) stopTransport();
    Object.values(state.audios).forEach(a => a.pause());
    updatePlaylistVolumes({});
    document.getElementById('now-playing').textContent = '';
    state.currentTopTrack = null;
  } else if (state.project) {
    renderText(); // re-render from markdown so we drop handles and re-clean
  }
  applyEditorChrome();
  scheduleScroll();
}

/* ==========================================================================
   Settings panel
   ========================================================================== */

const DEFAULT_COLORS = { bgColor: '#f4efe6', textColor: '#2b2418' };

// Background + text color drive the whole page; editor.css derives the softer
// UI shades (labels, rules, fields) from these two
function applyColors() {
  const root = document.documentElement.style;
  root.setProperty('--bg', meta().bgColor);
  root.setProperty('--ink', meta().textColor);
  const low = contrastRatio(meta().bgColor, meta().textColor) < 4.5;
  document.getElementById('contrast-warning').hidden = !low;
  // Keywords darken their color on light pages and brighten it on dark ones
  document.body.dataset.tone = luminance(meta().bgColor) < 0.25 ? 'dark' : 'light';
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function applyDocStyle() {
  applyColors();
  const text = document.getElementById('text');
  text.style.setProperty('--text-font', Fonts.use(meta().fontFamily));
  text.style.setProperty('--font-body', meta().fontBody + 'px');
  text.style.setProperty('--font-h1',   meta().fontH1   + 'px');
  text.style.setProperty('--font-h2',   meta().fontH2   + 'px');
}

// Font sizes have a slider and a px number field that stay in sync
const SLIDERS = [
  { id: 'fade-buffer', key: 'fadeBuffer' },
  { id: 'font-body',   key: 'fontBody', num: 'font-body-num' },
  { id: 'font-h1',     key: 'fontH1',   num: 'font-h1-num' },
  { id: 'font-h2',     key: 'fontH2',   num: 'font-h2-num' },
];

function syncSettingsInputs() {
  document.getElementById('meta-title').value = meta().title;
  document.getElementById('meta-author').value = meta().author;
  document.getElementById('font-family').value = Fonts.byKey(meta().fontFamily).key;
  document.getElementById('color-bg').value = meta().bgColor;
  document.getElementById('color-text').value = meta().textColor;
  SLIDERS.forEach(({ id, key, num }) => {
    document.getElementById(id).value = meta()[key];
    if (num) document.getElementById(num).value = meta()[key];
  });
}

function setupSettingsPanel() {
  ['title', 'author'].forEach(key => {
    const input = document.getElementById('meta-' + key);
    input.addEventListener('input', () => {
      meta()[key] = input.value;
      renderHeader();
      markDirty();
    });
  });

  [['color-bg', 'bgColor'], ['color-text', 'textColor']].forEach(([id, key]) => {
    const input = document.getElementById(id);
    input.addEventListener('input', () => {
      meta()[key] = input.value;
      applyColors();
      markDirty();
    });
  });
  document.getElementById('btn-reset-colors').addEventListener('click', () => {
    Object.assign(meta(), DEFAULT_COLORS);
    syncSettingsInputs();
    applyColors();
    markDirty();
  });

  const fontSelect = document.getElementById('font-family');
  Fonts.LIST.forEach(f => fontSelect.add(new Option(f.label, f.key)));
  fontSelect.addEventListener('change', () => {
    meta().fontFamily = fontSelect.value;
    applyDocStyle();
    markDirty();
    scheduleScroll(); // text reflows, keyword lines move
  });

  SLIDERS.forEach(({ id, key, num }) => {
    const sl = document.getElementById(id);
    const box = num && document.getElementById(num);
    const set = value => {
      meta()[key] = value;
      sl.value = value;
      if (box && document.activeElement !== box) box.value = value;
      applyDocStyle();
      markDirty();
      scheduleScroll();
    };
    sl.addEventListener('input', () => set(parseInt(sl.value, 10)));
    if (!box) return;
    // Typing applies as soon as it's a number in range; leaving the field snaps it into range
    box.addEventListener('input', () => {
      const v = parseInt(box.value, 10);
      if (v >= +box.min && v <= +box.max) set(v);
    });
    box.addEventListener('change', () => {
      const v = Math.round(Math.min(+box.max, Math.max(+box.min, parseFloat(box.value) || meta()[key])));
      box.value = v;
      if (v !== meta()[key]) set(v);
    });
  });

  const btn = document.getElementById('btn-save-defaults');
  btn.addEventListener('click', () => {
    const d = { fontFamily: meta().fontFamily, bgColor: meta().bgColor, textColor: meta().textColor };
    SLIDERS.forEach(({ key }) => { d[key] = meta()[key]; });
    try { localStorage.setItem(DEFAULTS_KEY, JSON.stringify(d)); } catch {}
    btn.textContent = 'saved';
    setTimeout(() => { btn.textContent = 'save as defaults'; }, 1400);
  });
}

/* ==========================================================================
   Editor
   ========================================================================== */

function setupEditor() {
  const text = document.getElementById('text');

  text.addEventListener('dragover', e => {
    if (state.mode !== 'edit') return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    text.classList.add('drag-over');
  });
  text.addEventListener('dragleave', () => text.classList.remove('drag-over'));
  text.addEventListener('drop', e => {
    text.classList.remove('drag-over');
    if (state.mode !== 'edit') return;
    if (e.dataTransfer.files.length) {
      e.preventDefault();
      handleFileDropOnText(e);
      return;
    }
    const songId = e.dataTransfer.getData('application/x-mixtape-song');
    if (!songId) return;
    e.preventDefault();
    handleSongDrop(songId, e);
  });

  // Keep the selection in the text when toolbar buttons are clicked
  document.getElementById('editor-toolbar').addEventListener('mousedown', e => {
    if (e.target.closest('button')) e.preventDefault();
  });

  text.addEventListener('input', debounce(afterEdit, 350));
}

// Images dropped onto the text go in at the drop point; audio goes to the playlist
async function handleFileDropOnText(e) {
  const files = [...e.dataTransfer.files];
  const images = files.filter(f => Project.IMAGE_RE.test(f.name) || f.type.startsWith('image/'));
  const audio = files.filter(f => !images.includes(f));
  const range = rangeFromPoint(e.clientX, e.clientY);
  for (const img of images) await insertImage(img, range);
  if (audio.length) addSongFiles(audio);
}

function rangeFromPoint(x, y) {
  let range = null;
  if (document.caretRangeFromPoint) {
    range = document.caretRangeFromPoint(x, y);
  } else if (document.caretPositionFromPoint) {
    const pos = document.caretPositionFromPoint(x, y);
    if (pos) { range = document.createRange(); range.setStart(pos.offsetNode, pos.offset); }
  }
  const text = document.getElementById('text');
  return range && text.contains(range.startContainer) ? range : null;
}

async function insertImage(file, range) {
  const path = Project.uniquePath(state.project, 'images/', file.name);
  await storeFile(path, file);
  const img = document.createElement('img');
  img.dataset.projectSrc = path;
  img.alt = '';
  img.src = Project.urlFor(state.project, path);
  const text = document.getElementById('text');
  if (range && text.contains(range.startContainer)) {
    range.collapse(true);
    range.insertNode(img);
  } else {
    const p = document.createElement('p');
    p.appendChild(img);
    text.appendChild(p);
  }
  afterEdit();
}

function setupImageButton() {
  const input = document.getElementById('input-image');
  document.getElementById('btn-image').addEventListener('click', () => {
    if (state.mode !== 'edit') return;
    const sel = window.getSelection();
    const text = document.getElementById('text');
    _imageRange = sel && sel.rangeCount && text.contains(sel.getRangeAt(0).startContainer)
      ? sel.getRangeAt(0).cloneRange() : null;
    input.click();
  });
  input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (file) await insertImage(file, _imageRange);
    _imageRange = null;
  });
}

function handleSongDrop(songId, dropEvent) {
  const closest = dropEvent.target?.closest?.bind(dropEvent.target);

  // Drop onto a keyword span — point it at this song (it can differ from the
  // passage around it; keywords only draw a line to their song, they don't play)
  const kwSpan = closest?.('[data-keyword]');
  if (kwSpan) {
    const trackId = findOrCreateTrack(songId);
    kwSpan.dataset.keyword = trackId;
    kwSpan.style.setProperty('--track-color', meta().tracks[trackId].color);
    kwSpan.classList.add('keyword');
    afterEdit();
    return;
  }

  // Drop onto an existing audio block — replace its song
  const targetSpan = closest?.('[data-track]');
  if (targetSpan) {
    const id = targetSpan.dataset.track;
    meta().tracks[id] = { ...meta().tracks[id], song: songId, color: colorForSong(songId, id) || meta().tracks[id]?.color || pickColor() };
    paintSpans();
    markDirty(); // the text is unchanged, only the binding moved
    afterEdit();
    return;
  }

  // Otherwise wrap the current selection
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
    alert('highlight some text first, then drop the song onto it.');
    return;
  }
  const range = sel.getRangeAt(0);
  const text = document.getElementById('text');
  if (!text.contains(range.commonAncestorContainer)) return;

  // Refuse nested wrapping
  let node = range.commonAncestorContainer;
  while (node && node !== text) {
    if (node.nodeType === 1 && node.hasAttribute && node.hasAttribute('data-track')) {
      alert('that text is already inside a tracked region. unlink it first.');
      return;
    }
    node = node.parentNode;
  }

  const id = nextTrackId();
  const color = colorForSong(songId) || pickColor();
  wrapRange(range, { 'data-track': id }, ['tracked'], color);

  meta().tracks[id] = { song: songId, color };
  sel.removeAllRanges();
  afterEdit();
}

const BLOCK_SEL = 'p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, figure, div';

// Wrap a selection in spans — one per paragraph it touches, all with the same
// attributes. A span must never contain a paragraph: browsers don't paint an
// inline element's background across block children, and the markdown breaks.
// (Triple-click selections end at the start of the *next* paragraph.)
function wrapRange(range, attrs, classes, color) {
  const text = document.getElementById('text');
  const root = range.commonAncestorContainer;
  const nodes = [];
  if (root.nodeType === Node.TEXT_NODE) {
    nodes.push(root);
  } else {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode());) if (range.intersectsNode(n)) nodes.push(n);
  }

  // Group the selected part of each text node by the block it sits in
  const groups = [];
  for (const n of nodes) {
    if (n.parentElement.closest('.handle')) continue;
    const start = n === range.startContainer ? range.startOffset : 0;
    const end = n === range.endContainer ? range.endOffset : n.length;
    if (start >= end) continue;
    const block = n.parentElement.closest(BLOCK_SEL);
    const last = groups.at(-1);
    if (last && last.block === block) { last.endNode = n; last.endOffset = end; }
    else groups.push({ block, startNode: n, startOffset: start, endNode: n, endOffset: end });
  }

  // Wrap from the end backwards so earlier offsets stay valid
  let first = null;
  for (const g of groups.reverse()) {
    const r = document.createRange();
    r.setStart(g.startNode, g.startOffset);
    r.setEnd(g.endNode, g.endOffset);
    if (!r.toString().trim() || !text.contains(g.startNode)) continue;
    first = wrapInline(r, attrs, classes, color);
  }
  return first;
}

function wrapInline(range, attrs, classes, color) {
  const span = document.createElement('span');
  Object.entries(attrs).forEach(([k, v]) => span.setAttribute(k, v));
  classes.forEach(c => span.classList.add(c));
  if (color) span.style.setProperty('--track-color', color);
  try {
    range.surroundContents(span);
  } catch {
    const frag = range.extractContents();
    span.appendChild(frag);
    range.insertNode(span);
  }
  return span;
}

function nextTrackId() {
  let max = 0;
  Object.keys(meta().tracks).forEach(id => {
    const m = id.match(/^t(\d+)$/);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  });
  return 't' + (max + 1);
}

// Same lightness, hues spread around the wheel (OKLCH L .72 C .12) and ordered
// so consecutive songs get distant hues — all of them show up on the cream paper
const COLOR_PALETTE = [
  '#e6857e', '#17bac8', '#a2ad4f', '#aa95e8', '#d49648', '#67aaed',
  '#57bc8a', '#d686bc', '#e28b63', '#39b4dd', '#83b567', '#c68bd3',
];
function pickColor() {
  const used = new Set(Object.values(meta().tracks).map(t => t.color));
  for (const c of COLOR_PALETTE) if (!used.has(c)) return c;
  const h = Math.floor(Math.random() * 360);
  return `hsl(${h}, 32%, 70%)`;
}

// The color a song already has elsewhere in the text, so one song = one color
function colorForSong(songId, exceptTrack) {
  const t = Object.entries(meta().tracks).find(([id, t]) => t.song === songId && id !== exceptTrack && t.color);
  return t ? t[1].color : null;
}

function findOrCreateTrack(songId) {
  const existing = Object.entries(meta().tracks).find(([, t]) => t.song === songId);
  if (existing) return existing[0];
  const id = nextTrackId();
  meta().tracks[id] = { song: songId, color: pickColor() };
  return id;
}

// A passage is every span with the same data-track id (one per paragraph it
// covers). It gets one start handle before its first span and one end handle
// after its last.
function applyEditorChrome() {
  document.querySelectorAll('#text .handle').forEach(h => h.remove());
  if (state.mode !== 'edit') return;

  const passages = new Map();
  document.querySelectorAll('#text [data-track]').forEach(span => {
    const id = span.dataset.track;
    if (!passages.has(id)) passages.set(id, []);
    passages.get(id).push(span);
  });

  passages.forEach((spans, id) => {
    const color = (meta().tracks[id] || {}).color || '#888';
    const make = edge => {
      const h = document.createElement('span');
      h.className = `handle handle-${edge}`;
      h.contentEditable = 'false';
      h.title = 'drag to move · click to remove';
      h.style.setProperty('--track-color', color);
      setupHandle(h, id, edge, color);
      h.addEventListener('mouseenter', () => passageSpans(id).forEach(s => s.classList.add('passage-hover')));
      h.addEventListener('mouseleave', () => passageSpans(id).forEach(s => s.classList.remove('passage-hover')));
      return h;
    };
    spans[0].before(make('start'));
    spans.at(-1).after(make('end'));
  });
}

function passageSpans(id) {
  return [...document.querySelectorAll(`#text [data-track="${cssEsc(id)}"]`)];
}

function removePassage(id) {
  passageSpans(id).forEach(unwrapSpan);
  afterEdit();
}

function unwrapSpan(span) {
  span.querySelectorAll('.handle').forEach(h => h.remove());
  const parent = span.parentNode;
  while (span.firstChild) parent.insertBefore(span.firstChild, span);
  parent.removeChild(span);
  parent.normalize();
}

/* --------------------------------------------------------------------------
   Passage handles: click removes the passage, drag moves that edge
   -------------------------------------------------------------------------- */

const DRAG_THRESHOLD = 4; // px of movement before a press counts as a drag

function setupHandle(handle, id, edge, color) {
  handle.addEventListener('pointerdown', down => {
    if (down.button !== 0) return;
    down.preventDefault(); // no text selection / focus while dragging
    handle.setPointerCapture(down.pointerId);
    let dragging = false;
    let point = null;
    const caret = document.getElementById('drag-caret') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'drag-caret' }));

    const onMove = e => {
      if (!dragging && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < DRAG_THRESHOLD) return;
      if (!dragging) { dragging = true; document.body.classList.add('dragging-edge'); }
      point = snapPoint(rangeFromPoint(e.clientX, e.clientY), e.clientX);
      const rect = point && (point.getClientRects()[0] || point.getBoundingClientRect());
      caret.hidden = !rect || !rect.height;
      if (rect && rect.height) {
        Object.assign(caret.style, { left: rect.left - 1 + 'px', top: rect.top + 'px', height: rect.height + 'px', background: color });
      }
    };
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
      document.body.classList.remove('dragging-edge');
      caret.hidden = true;
      passageSpans(id).forEach(s => s.classList.remove('passage-hover'));
      if (!dragging) {
        const n = passageSpans(id).length;
        if (confirm(`remove this track binding${n > 1 ? ` (all ${n} paragraphs)` : ''}? (keeps the text)`)) removePassage(id);
      } else if (point) {
        moveEdge(id, edge, point);
      }
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  });
}

// Keep a drop point out of the handles and from cutting a keyword in two
function snapPoint(range, x) {
  if (!range) return null;
  const el = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
  const stopper = el.closest('.handle') || el.closest('[data-keyword]');
  if (stopper) {
    const r = stopper.getBoundingClientRect();
    if (x < r.left + r.width / 2) range.setStartBefore(stopper);
    else range.setStartAfter(stopper);
    range.collapse(true);
  }
  return range;
}

// Move the start or end of passage `id` to `point`. Growing can reach into
// other paragraphs (wrapRange makes one span per paragraph) and stops at any
// other passage. Shrinking drops whole paragraphs it passes and trims the one
// the point lands in.
function moveEdge(id, edge, point) {
  const text = document.getElementById('text');
  if (!text.contains(point.startContainer)) return;
  text.querySelectorAll('.handle').forEach(h => h.remove()); // the live range adjusts

  const color = (meta().tracks[id] || {}).color;
  const before = (a, b) => a.compareBoundaryPoints(Range.START_TO_START, b) < 0;
  const startOf = n => { const r = document.createRange(); r.setStartBefore(n); return r; };
  const endOf = n => { const r = document.createRange(); r.setStartAfter(n); return r; };
  const p = document.createRange(); p.setStart(point.startContainer, point.startOffset);
  const spans = passageSpans(id);
  const first = spans[0], last = spans.at(-1);
  const others = () => [...text.querySelectorAll('[data-track]')].filter(o => o.dataset.track !== id);
  const unwrap = s => { while (s.firstChild) s.before(s.firstChild); s.remove(); };

  if (edge === 'start') {
    if (before(p, startOf(first))) {                       // grow backwards
      const extra = document.createRange();
      extra.setStart(p.startContainer, p.startOffset);
      extra.setEndBefore(first);
      others().filter(o => extra.intersectsNode(o)).forEach(o => extra.setStartAfter(o));
      if (!extra.collapsed) wrapRange(extra, { 'data-track': id }, ['tracked'], color);
    } else if (before(p, endOf(last))) {                   // shrink (never to nothing)
      for (const s of spans) {
        if (!before(p, endOf(s)) && !s.contains(p.startContainer)) { unwrap(s); continue; }
        if (s.contains(p.startContainer)) {
          const cut = document.createRange();
          cut.setStart(s, 0);
          cut.setEnd(p.startContainer, p.startOffset);
          if (cut.toString().length < s.textContent.length) s.before(cut.extractContents());
        }
        break;
      }
    }
  } else {
    if (!before(p, endOf(last)) && !last.contains(p.startContainer)) { // grow forwards
      const extra = document.createRange();
      extra.setStartAfter(last);
      extra.setEnd(p.startContainer, p.startOffset);
      others().filter(o => extra.intersectsNode(o)).reverse().forEach(o => extra.setEndBefore(o));
      if (!extra.collapsed) wrapRange(extra, { 'data-track': id }, ['tracked'], color);
    } else if (before(startOf(first), p)) {                 // shrink (never to nothing)
      for (const s of [...spans].reverse()) {
        if (!s.contains(p.startContainer) && !before(startOf(s), p)) { unwrap(s); continue; }
        if (s.contains(p.startContainer)) {
          const cut = document.createRange();
          cut.setStart(p.startContainer, p.startOffset);
          cut.setEnd(s, s.childNodes.length);
          if (cut.toString().length < s.textContent.length) s.after(cut.extractContents());
        }
        break;
      }
    }
  }
  // never leave the passage empty
  if (!passageSpans(id).length) { afterEdit(); return; }
  text.normalize(); // drops empty text nodes left by splitting, so neighbours touch
  mergePassages(text);
  text.normalize();
  afterEdit();
}

// Join a passage with an identical passage right next to it (left over from growing)
function mergePassages(root) {
  root.querySelectorAll('[data-track]').forEach(s => {
    if (!s.isConnected) return;
    let n = s.nextSibling;
    while (n && n.nodeType === 1 && n.matches('[data-track]') && n.dataset.track === s.dataset.track) {
      while (n.firstChild) s.appendChild(n.firstChild);
      const next = n.nextSibling;
      n.remove();
      n = next;
    }
    let prev = s.previousSibling;
    if (prev && prev.nodeType === 1 && prev.matches('[data-track]') && prev.dataset.track === s.dataset.track) {
      while (s.firstChild) prev.appendChild(s.firstChild);
      s.remove();
    }
  });
}

function unwrapSpan(span) {
  span.querySelectorAll('.handle').forEach(h => h.remove());
  const parent = span.parentNode;
  while (span.firstChild) parent.insertBefore(span.firstChild, span);
  parent.removeChild(span);
  parent.normalize();
}

// Bold / italic toggle on the selection (⌘B / ⌘I also work natively).
// <b>/<i> become **…** / _…_ in the markdown.
function setupFormatButtons() {
  const buttons = { bold: document.getElementById('btn-bold'), italic: document.getElementById('btn-italic') };
  const text = document.getElementById('text');
  const selectionInText = () => {
    const sel = window.getSelection();
    return sel && sel.rangeCount > 0 && text.contains(sel.getRangeAt(0).commonAncestorContainer);
  };
  Object.entries(buttons).forEach(([cmd, btn]) => {
    btn.addEventListener('click', () => {
      if (state.mode !== 'edit' || !selectionInText()) return;
      document.execCommand('styleWithCSS', false, false); // <b>/<i>, not inline styles
      document.execCommand(cmd);
      updateFormatButtons();
      afterEdit();
    });
  });
  document.addEventListener('selectionchange', updateFormatButtons);

  function updateFormatButtons() {
    const on = state.mode === 'edit' && !state.sourceMode && selectionInText();
    Object.entries(buttons).forEach(([cmd, btn]) => {
      btn.classList.toggle('active', on && document.queryCommandState(cmd));
    });
  }
}

function setupKeywordButton() {
  document.getElementById('btn-keyword').addEventListener('click', () => {
    if (state.mode !== 'edit') return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
      alert('select some text first.');
      return;
    }
    const range = sel.getRangeAt(0);

    // Walk up to find any parent data-track span — if found, auto-link to it
    let node = range.commonAncestorContainer;
    let parentTrackId = null;
    while (node && node.id !== 'text') {
      if (node.nodeType === 1 && node.hasAttribute?.('data-track')) {
        parentTrackId = node.dataset.track;
        break;
      }
      node = node.parentNode;
    }

    // Inside a track block: link to that track. Outside: unlinked keyword — drag a song onto it
    const id    = parentTrackId || '';
    const color = parentTrackId ? (meta().tracks[parentTrackId]?.color || null) : null;

    wrapRange(range, { 'data-keyword': id }, ['keyword'], color);
    sel.removeAllRanges();
    afterEdit();
  });
}

function setupUnlinkButton() {
  document.getElementById('btn-unlink').addEventListener('click', () => {
    if (state.mode !== 'edit') return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) {
      alert('place your cursor inside a tracked or keyword region.');
      return;
    }
    let node = sel.getRangeAt(0).commonAncestorContainer;
    while (node && node.id !== 'text') {
      if (
        node.nodeType === 1 &&
        node.hasAttribute &&
        (node.hasAttribute('data-keyword') || node.hasAttribute('data-track'))
      ) {
        if (node.hasAttribute('data-track')) removePassage(node.dataset.track);
        else { unwrapSpan(node); afterEdit(); }
        return;
      }
      node = node.parentNode;
    }
  });
}

function setupSourceToggle() {
  const ta = document.getElementById('source-editor');
  document.getElementById('btn-source').addEventListener('click', () => toggleSourceMode(!state.sourceMode));

  ta.addEventListener('input', debounce(() => {
    // Leaving source mode already took the textarea's value; a late call would undo later changes
    if (!state.sourceMode) return;
    state.project.text = ta.value;
    markDirty();
  }, 350));
}

function toggleSourceMode(on) {
  const ta = document.getElementById('source-editor');
  if (on === state.sourceMode) return;

  if (on) {
    // Rendered → source: flush any pending DOM edits, then show raw markdown
    afterEdit();
    ta.value = state.project.text;
    ta.focus();
  } else {
    // Source → rendered: take textarea value and re-render
    if (ta.value !== state.project.text) {
      state.project.text = ta.value;
      markDirty();
    }
  }
  state.sourceMode = on;
  document.body.dataset.sourceMode = String(on);
  // Track-binding buttons operate on the rendered DOM
  ['btn-bold', 'btn-italic', 'btn-keyword', 'btn-unlink', 'btn-image'].forEach(id =>
    document.getElementById(id).classList.toggle('hidden', on));
  if (!on) {
    renderText();
    afterEdit(); // drop bindings whose passages were deleted in the source
  }
}

// What the rendered text says, as markdown. Compared against _renderedMd so a
// round trip through the DOM alone doesn't reformat project.text.
let _renderedMd = '';
function domToMarkdown() {
  // Clone into a document with no window, so restored image paths aren't fetched
  const inert = document.implementation.createHTMLDocument('');
  const clone = inert.importNode(document.getElementById('text'), true);
  clone.querySelectorAll('.handle').forEach(h => h.remove());
  // Strip transient style on tracked spans so saved html is clean
  clone.querySelectorAll('[data-track], [data-keyword]').forEach(s => {
    s.removeAttribute('style');
    s.classList.remove('tracked', 'keyword');
    if (!s.classList.length) s.removeAttribute('class');
  });
  // Put project image paths back in place of blob URLs
  clone.querySelectorAll('img[data-project-src]').forEach(img => {
    img.setAttribute('src', img.dataset.projectSrc);
    img.removeAttribute('data-project-src');
    img.classList.remove('missing');
    if (!img.classList.length) img.removeAttribute('class');
    if (img.alt.startsWith('missing image: ')) img.alt = '';
  });
  return getTurndown().turndown(clone.innerHTML);
}

// Sync project.text and tracks from the live DOM, then autosave
function afterEdit() {
  if (state.sourceMode || !state.project) return; // the textarea keeps project.text current
  const text = document.getElementById('text');
  const md = domToMarkdown();

  // Prune tracks no longer referenced by any span (audio block or linked keyword)
  const usedIds = new Set();
  text.querySelectorAll('[data-track]').forEach(s => usedIds.add(s.dataset.track));
  text.querySelectorAll('[data-keyword]').forEach(s => {
    if (s.dataset.keyword) usedIds.add(s.dataset.keyword);
  });
  let pruned = false;
  Object.keys(meta().tracks).forEach(id => {
    if (!usedIds.has(id)) { delete meta().tracks[id]; pruned = true; }
  });

  const textChanged = md !== _renderedMd;
  if (textChanged) { state.project.text = md; _renderedMd = md; }
  if (textChanged || pruned) markDirty();
  else persistSoon();

  refreshPlaylistColors();
  applyEditorChrome();
  setupAudio();
  scheduleScroll();
}

/* ==========================================================================
   Transport (playlist navigation + sequential playback, preview only)
   ========================================================================== */

function setupTransport() {
  document.getElementById('btn-playpause').addEventListener('click', togglePlay);
  document.getElementById('btn-stop').addEventListener('click', stopTransport);
  document.getElementById('btn-next').addEventListener('click', nextTransport);
  document.getElementById('btn-prev').addEventListener('click', prevTransport);

  document.addEventListener('keydown', e => {
    if (state.mode === 'edit' || !state.project) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) return;
    // Space is left alone so it scrolls the page like any reader expects
    if (e.key === 'ArrowLeft') { e.preventDefault(); prevTransport(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); nextTransport(); }
  });
}

function togglePlay() {
  if (_transportPlaying) {
    pauseTransport();
  } else if (_transportPaused && _transportEl) {
    resumeTransport();
  } else {
    if (_transportIndex < 0 && songs().length > 0) selectPlaylistItem(0);
    playTransport();
  }
}

function selectPlaylistItem(index) {
  _transportIndex = index;
  _transportSong  = songs()[index]?.id || null;
  document.querySelectorAll('.playlist-item').forEach((li, i) => {
    li.classList.toggle('selected', i === index);
  });
}

function findTrackForSong(songId) {
  const entry = Object.entries(meta().tracks).find(([, t]) => t.song === songId);
  return entry ? entry[0] : null;
}

function playTransport() {
  if (_transportIndex < 0 || !_transportSong) return;
  ++_transportGeneration;
  const gen = _transportGeneration;

  // Silence all scroll-driven audios and disable their looping
  Object.values(state.audios).forEach(a => { a.pause(); a.loop = false; a.volume = 0; });
  if (_transportAudio) { _transportAudio.pause(); _transportAudio = null; }

  // Use existing track audio if bound to text, otherwise create an ad-hoc Audio
  const trackId = findTrackForSong(_transportSong);
  let audio;
  if (trackId && state.audios[trackId]) {
    audio = state.audios[trackId];
  } else {
    const url = songUrl(songById(_transportSong));
    if (!url) { nextTransport(); return; }
    audio = new Audio(url);
    _transportAudio = audio;
  }
  audio.loop = false;
  audio.currentTime = 0;
  audio.volume = 0.85;
  audio.play().catch(() => {});
  onTransportEnd(audio, gen);
  _transportEl = audio;
  _transportPaused = false;

  _transportPlaying = true;
  updateTransportUI();
  updateTransportVolumeBars();
  updateNowPlaying();
  scrollPlaylistToSelected();
  if (trackId) scrollToTrack(trackId);
}

// Advance to the next song when this one finishes — unless the transport has
// since been paused, stopped or skipped (each of those bumps the generation)
function onTransportEnd(audio, gen) {
  audio.addEventListener('ended', () => {
    if (gen === _transportGeneration) nextTransport();
  }, { once: true });
}

function pauseTransport() {
  ++_transportGeneration;
  if (_transportEl) _transportEl.pause();
  _transportPlaying = false;
  _transportPaused = true;
  updateTransportUI();
  updateNowPlaying();
}

function resumeTransport() {
  const gen = ++_transportGeneration;
  _transportEl.loop = false;
  _transportEl.volume = 0.85;
  _transportEl.play().catch(() => {});
  onTransportEnd(_transportEl, gen);
  _transportPlaying = true;
  _transportPaused = false;
  updateTransportUI();
  updateTransportVolumeBars();
  updateNowPlaying();
}

function stopTransport() {
  ++_transportGeneration;
  Object.values(state.audios).forEach(a => {
    a.pause();
    a.currentTime = 0;
    a.loop = true;
    a.volume = 0;
  });
  if (_transportAudio) { _transportAudio.pause(); _transportAudio = null; }
  _transportPlaying = false;
  _transportPaused = false;
  _transportEl = null;
  updateTransportUI();
  updateNowPlaying();
  updatePlaylistVolumes({});
  scheduleScroll(); // re-engage scroll-driven engine
}

function nextTransport() {
  if (_transportIndex >= songs().length - 1) { stopTransport(); return; }
  selectPlaylistItem(_transportIndex + 1);
  playTransport();
}

function prevTransport() {
  // If more than 3 seconds in, restart current song; otherwise go to previous
  const audio = _transportEl;
  if (audio && audio.currentTime > 3) { audio.currentTime = 0; return; }
  if (_transportIndex <= 0) return;
  selectPlaylistItem(_transportIndex - 1);
  playTransport();
}

function scrollToTrack(trackId) {
  const span = document.querySelector(`#text [data-track="${cssEsc(trackId)}"]`);
  if (!span) return;
  const rect = span.getBoundingClientRect();
  _suppressScrollStop = true;
  window.scrollTo({
    top: window.scrollY + rect.top + rect.height / 2 - window.innerHeight / 2,
    behavior: 'smooth',
  });
  // Re-enable after smooth scroll animation has had time to finish
  setTimeout(() => { _suppressScrollStop = false; }, 700);
}

function updateTransportUI() {
  document.getElementById('btn-playpause').textContent = _transportPlaying ? '⏸' : '▶';
}

function scrollPlaylistToSelected(li) {
  const sidebar = document.getElementById('sidebar');
  if (!li) li = document.querySelector('.playlist-item.selected');
  if (!li || !sidebar) return;
  const target = li.offsetTop + li.offsetHeight / 2 - sidebar.clientHeight / 2;
  sidebar.scrollTo({ top: target, behavior: 'smooth' });
}

function updateTransportVolumeBars() {
  const vol = {};
  if (_transportSong) vol[_transportSong] = 1.0;
  updatePlaylistVolumes(vol);
}

/* ==========================================================================
   Utils
   ========================================================================== */

function downloadBlob(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
}
function escapeAttr(s) {
  return String(s).replace(/"/g, '&quot;');
}
function debounce(fn, ms) {
  let h;
  return (...args) => {
    clearTimeout(h);
    h = setTimeout(() => fn(...args), ms);
  };
}

/* ==========================================================================
   Go
   ========================================================================== */

boot();
