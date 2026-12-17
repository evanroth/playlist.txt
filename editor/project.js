/* ==========================================================================
   playlist.txt editor — project model, browser autosave, folder + zip I/O
   ==========================================================================

   A project is a folder (or a .zip of one):

     mixtape.json   { format, version: 2, title, author, settings…,
                      songs:  [ { id, file: "songs/…", title, artist } ],   (playlist order)
                      tracks: { ID: { song: songId, color } } }
     text.md        markdown with <span data-track="ID"> / <span data-keyword="ID">
     songs/         audio files
     images/        images referenced from text.md

   In memory:  { meta, text, files: Map<path, Blob>, pending: Set<path>, dirHandle, dirName, dirty }
               pending = media added/replaced in the editor and not yet saved to the folder.
               Everything else in the folder belongs to the user: if they change a song or
               image there, saving adopts their version instead of overwriting it.
   Autosave:   IndexedDB — "kv" holds meta/text/dirHandle, "files" holds the blobs.
   ========================================================================== */

const Project = (() => {
  const FORMAT_VERSION = 2;
  const AUDIO_RE = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac)$/i;
  const IMAGE_RE = /\.(jpe?g|png|gif|webp|avif|svg)$/i;

  /* ------------------------------------------------------------------------
     Model
     ------------------------------------------------------------------------ */

  function create(defaults, title = 'Untitled playlist') {
    return wrap(
      normalizeMeta({ title }, defaults),
      `# ${title}\n\nStart writing here. Add songs on the left, highlight a passage, then drag a song onto it.\n`,
      new Map()
    );
  }

  function wrap(meta, text, files) {
    return { meta, text, files, pending: new Set(), dirHandle: null, dirName: '', dirty: false, _urls: new Map() };
  }

  function normalizeMeta(m, def) {
    const num = (v, d) => (typeof v === 'number' ? v : d);
    return {
      format: 'playlist.txt',
      version: FORMAT_VERSION,
      title: m.title || '',
      author: m.author || '',
      seoTitle: typeof m.seoTitle === 'string' ? m.seoTitle : '',
      description: typeof m.description === 'string' ? m.description : '',
      fadeBuffer: num(m.fadeBuffer, def.fadeBuffer),
      fontBody: num(m.fontBody, def.fontBody),
      lineHeight: num(m.lineHeight, def.lineHeight),
      fontH1: num(m.fontH1, def.fontH1),
      fontH2: num(m.fontH2, def.fontH2),
      fontFamily: typeof m.fontFamily === 'string' ? m.fontFamily : def.fontFamily,
      bgColor: isHex(m.bgColor) ? m.bgColor : def.bgColor,
      textColor: isHex(m.textColor) ? m.textColor : def.textColor,
      songs: Array.isArray(m.songs) ? m.songs : [],
      tracks: m.tracks || {},
    };
  }

  function isHex(c) { return typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c); }

  function nextSongId(p) {
    let max = 0;
    p.meta.songs.forEach(s => {
      const m = /^s(\d+)$/.exec(s.id);
      if (m) max = Math.max(max, +m[1]);
    });
    return 's' + (max + 1);
  }

  function safeName(name) {
    return name.replace(/[\/\\\u0000-\u001f]/g, '-').trim() || 'file';
  }

  function uniquePath(p, dir, name) {
    name = safeName(name);
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    let path = dir + name;
    for (let i = 2; p.files.has(path); i++) path = `${dir}${base} (${i})${ext}`;
    return path;
  }

  function normalizePath(src) {
    return src.replace(/^\.\//, '');
  }

  function isRelative(src) {
    return !!src && !/^([a-z][a-z0-9+.-]*:|\/|#)/i.test(src);
  }

  function urlFor(p, path) {
    path = normalizePath(path);
    if (!p.files.has(path)) return null;
    if (!p._urls.has(path)) p._urls.set(path, URL.createObjectURL(p.files.get(path)));
    return p._urls.get(path);
  }

  function revokeUrls(p) {
    p._urls.forEach(u => URL.revokeObjectURL(u));
    p._urls.clear();
  }

  async function putFile(p, path, blob) {
    p.files.set(path, blob);
    p.pending.add(path);
    await Store.putFile(path, blob);
  }

  async function deleteFile(p, path) {
    forgetUrl(p, path);
    p.files.delete(path);
    p.pending.delete(path);
    await Store.deleteFile(path);
  }

  function forgetUrl(p, path) {
    if (p._urls.has(path)) { URL.revokeObjectURL(p._urls.get(path)); p._urls.delete(path); }
  }

  // A File taken from disk stops being readable once that file is changed,
  // moved or deleted ("NotReadableError"), so check before relying on one
  async function readable(blob) {
    try { await blob.slice(0, 1).arrayBuffer(); return true; }
    catch { return false; }
  }

  // Use the folder's version of a file from now on (and back it up)
  function adopt(p, path, file) {
    forgetUrl(p, path);
    p.files.set(path, file);
    p.pending.delete(path);
    Store.putFile(path, file).catch(() => {});
  }

  async function backupCopy(path) {
    try {
      const b = await Store.getFile(path);
      return b && (await readable(b)) ? b : null;
    } catch { return null; }
  }

  async function diskFile(dir, path) {
    try {
      let d = dir;
      const parts = path.split('/');
      for (const seg of parts.slice(0, -1)) d = await d.getDirectoryHandle(seg);
      return await (await d.getFileHandle(parts.at(-1))).getFile();
    } catch { return null; }
  }

  /* ------------------------------------------------------------------------
     Song names: ID3 tags first, then "Artist, Title" / "Artist - Title"
     ------------------------------------------------------------------------ */

  function parseSongName(filename) {
    let base = filename.replace(/^.*\//, '').replace(/\.[^.]+$/, '');
    base = base.replace(/^\d{1,3}(\s*[-.]\s*|\s+)/, ''); // leading track number
    const m = /^(.+?)(?:,\s*|\s+[-–—]\s+)(.+)$/.exec(base);
    if (m) return { artist: m[1].trim(), title: m[2].trim() };
    return { artist: '', title: base.trim() };
  }

  async function readTags(blob) {
    try {
      const head = new Uint8Array(await blob.slice(0, 10).arrayBuffer());
      if (head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return {}; // "ID3"
      const ver = head[3];
      const size = syncsafe(head, 6);
      const buf = new Uint8Array(await blob.slice(10, 10 + size).arrayBuffer());
      const idLen = ver === 2 ? 3 : 4;
      const hdrLen = ver === 2 ? 6 : 10;
      let off = 0;
      if (ver > 2 && (head[5] & 0x40)) off = ver === 4 ? syncsafe(buf, 0) : be32(buf, 0) + 4;
      const out = {};
      while (off + hdrLen <= buf.length) {
        const id = String.fromCharCode(...buf.subarray(off, off + idLen));
        if (!/^[A-Z0-9]+$/.test(id)) break;
        const len = ver === 2 ? (buf[off + 3] << 16) | (buf[off + 4] << 8) | buf[off + 5]
                  : ver === 4 ? syncsafe(buf, off + 4) : be32(buf, off + 4);
        const data = buf.subarray(off + hdrLen, off + hdrLen + len);
        if (id === 'TIT2' || id === 'TT2') out.title = decodeText(data);
        if (id === 'TPE1' || id === 'TP1') out.artist = decodeText(data);
        if (out.title && out.artist) break;
        off += hdrLen + len;
      }
      return out;
    } catch { return {}; }
  }

  function syncsafe(b, o) { return ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f); }
  function be32(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }

  function decodeText(data) {
    if (!data.length) return '';
    const enc = data[0];
    const body = data.subarray(1);
    const bigEndianBom = body[0] === 0xfe && body[1] === 0xff;
    const label = enc === 0 ? 'latin1'
                : enc === 1 ? (bigEndianBom ? 'utf-16be' : 'utf-16le')
                : enc === 2 ? 'utf-16be' : 'utf-8';
    return new TextDecoder(label).decode(body).replace(/\u0000.*$/s, '').trim();
  }

  /* ------------------------------------------------------------------------
     Reading a project from a folder handle, a folder <input>, or a zip
     ------------------------------------------------------------------------ */

  // Only what belongs to a project: the two root files, songs/*, images/**
  function wanted(path) {
    if (path === 'mixtape.json' || path === 'text.md') return true;
    if (/^songs\/[^/]+$/.test(path)) return AUDIO_RE.test(path);
    if (/^images\/.+/.test(path)) return IMAGE_RE.test(path);
    return false;
  }

  function isHidden(path) {
    return path.split('/').some(seg => seg.startsWith('.') || seg === '__MACOSX');
  }

  async function entriesFromDirHandle(dir) {
    const out = [];
    async function walk(d, prefix, depth) {
      for await (const [name, h] of d.entries()) {
        const path = prefix + name;
        if (isHidden(path)) continue;
        if (h.kind === 'directory') {
          if (depth === 0 ? (name === 'songs' || name === 'images') : prefix.startsWith('images/')) {
            await walk(h, path + '/', depth + 1);
          }
        } else if (wanted(path)) {
          out.push({ path, file: await h.getFile() });
        }
      }
    }
    await walk(dir, '', 0);
    return out;
  }

  function entriesFromFileList(list) {
    // webkitRelativePath is "<picked folder>/songs/x.mp3" — drop the first segment
    return [...list]
      .map(f => ({ path: f.webkitRelativePath.split('/').slice(1).join('/'), file: f }))
      .filter(e => !isHidden(e.path) && wanted(e.path));
  }

  async function entriesFromZip(blob) {
    const zip = await JSZip.loadAsync(blob);
    const all = Object.values(zip.files).filter(f => !f.dir && !isHidden(f.name));
    // Zips usually wrap everything in one top folder — find where mixtape.json/text.md live
    const marker = all
      .map(f => f.name)
      .filter(n => /(^|\/)(mixtape\.json|text\.md)$/.test(n))
      .sort((a, b) => a.split('/').length - b.split('/').length)[0];
    if (!marker) return [];
    const prefix = marker.slice(0, marker.lastIndexOf('/') + 1);
    const out = [];
    for (const f of all) {
      if (!f.name.startsWith(prefix)) continue;
      const path = f.name.slice(prefix.length);
      if (!wanted(path)) continue;
      out.push({ path, file: await f.async('blob') });
    }
    return out;
  }

  async function fromEntries(entries, defaults) {
    const byPath = new Map(entries.map(e => [e.path, e.file]));
    if (!byPath.has('mixtape.json') && !byPath.has('text.md')) {
      throw new Error("That doesn't look like a playlist.txt project — there's no mixtape.json or text.md in it.");
    }
    let raw = {};
    if (byPath.has('mixtape.json')) {
      try { raw = JSON.parse(await byPath.get('mixtape.json').text()); }
      catch { throw new Error("mixtape.json in that project couldn't be read (it isn't valid JSON)."); }
    }
    const text = byPath.has('text.md') ? await byPath.get('text.md').text() : '';
    const audioPaths = [...byPath.keys()].filter(p => p.startsWith('songs/'));

    const meta = raw.version >= 2 ? normalizeMeta(raw, defaults) : migrateV1(raw, audioPaths, defaults);

    // Songs that sit in songs/ but aren't in the playlist yet go on the end
    const listed = new Set(meta.songs.map(s => s.file));
    const p = wrap(meta, text, new Map());
    audioPaths.filter(f => !listed.has(f)).sort().forEach(file => {
      meta.songs.push({ id: nextSongId(p), file, ...parseSongName(file) });
    });

    meta.songs.forEach(s => { if (byPath.has(s.file)) p.files.set(s.file, byPath.get(s.file)); });
    byPath.forEach((blob, path) => { if (path.startsWith('images/')) p.files.set(path, blob); });
    return p;
  }

  // v1 (the original site): tracks bind to a filename in songs/, order in songOrder
  function migrateV1(raw, audioPaths, defaults) {
    const meta = normalizeMeta({ ...raw, songs: [], tracks: {} }, defaults);
    const names = audioPaths.map(p => p.slice('songs/'.length));
    const order = new Map((raw.songOrder || []).map((f, i) => [f, i]));
    names.sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity) || a.localeCompare(b));
    const idByName = new Map();
    names.forEach((name, i) => {
      const id = 's' + (i + 1);
      idByName.set(name, id);
      meta.songs.push({ id, file: 'songs/' + name, ...parseSongName(name) });
    });
    Object.entries(raw.tracks || {}).forEach(([id, t]) => {
      meta.tracks[id] = { song: idByName.get(t.file) || null, color: t.color };
    });
    return meta;
  }

  /* ------------------------------------------------------------------------
     Writing a project to a folder handle, or to a zip
     ------------------------------------------------------------------------ */

  function metaJson(p) {
    return JSON.stringify(p.meta, null, 2) + '\n';
  }

  // Returns { adopted, failed }: paths where the folder's newer version was kept,
  // and paths that couldn't be read from anywhere (left out of the save).
  async function writeToDir(dir, p, onProgress = () => {}) {
    await writeFile(dir, 'mixtape.json', new Blob([metaJson(p)], { type: 'application/json' }));
    await writeFile(dir, 'text.md', new Blob([p.text], { type: 'text/markdown' }));
    const result = { adopted: [], failed: [] };
    const files = [...p.files];
    for (let i = 0; i < files.length; i++) {
      const [path, blob] = files[i];
      onProgress(i, files.length);
      const parts = path.split('/');
      let d = dir;
      for (const seg of parts.slice(0, -1)) d = await d.getDirectoryHandle(seg, { create: true });
      const onDisk = await diskFile(dir, path);
      // Files don't change once added, so same name + size means already saved
      if (onDisk && onDisk.size === blob.size && !p.pending.has(path)) continue;

      // The folder has a different version the editor didn't put there: the user's, keep it
      if (onDisk && !p.pending.has(path) && (await readable(onDisk))) {
        adopt(p, path, onDisk);
        result.adopted.push(path);
        continue;
      }

      let src = (await readable(blob)) ? blob : await backupCopy(path);
      if (!src) {
        if (onDisk && (await readable(onDisk))) { adopt(p, path, onDisk); result.adopted.push(path); }
        else result.failed.push(path);
        continue;
      }
      await writeFile(d, parts.at(-1), src);
      if (src !== blob) { forgetUrl(p, path); p.files.set(path, src); }
      p.pending.delete(path);
    }
    return result;
  }

  async function writeFile(dir, name, blob) {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(blob);
    await w.close();
  }

  // A project folder is either empty or already has mixtape.json in it
  async function isProjectDirOrEmpty(dir) {
    let empty = true;
    for await (const [name] of dir.entries()) {
      if (name === 'mixtape.json') return true;
      if (!name.startsWith('.')) empty = false;
    }
    return empty;
  }

  // Returns { blob, adopted, failed } — unreadable files are left out and listed
  async function toZip(p, onProgress = () => {}) {
    const result = { adopted: [], failed: [] };
    let dir = null;
    try { if (p.dirHandle && (await p.dirHandle.queryPermission({ mode: 'read' })) === 'granted') dir = p.dirHandle; } catch {}
    const zip = new JSZip();
    const root = zip.folder(slug(p.meta.title) || 'playlist');
    root.file('mixtape.json', metaJson(p));
    root.file('text.md', p.text);
    for (const [path, blob] of [...p.files]) {
      if (await readable(blob)) { root.file(path, blob); continue; }
      const onDisk = dir && (await diskFile(dir, path));
      if (onDisk && (await readable(onDisk))) { adopt(p, path, onDisk); result.adopted.push(path); root.file(path, onDisk); continue; }
      const backup = await backupCopy(path);
      if (backup) { forgetUrl(p, path); p.files.set(path, backup); root.file(path, backup); continue; }
      result.failed.push(path);
    }
    // Audio and images are already compressed — STORE keeps zipping fast
    result.blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' }, m => onProgress(m.percent));
    return result;
  }

  function slug(s) {
    return String(s || '')
      .normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
      .slice(0, 60);
  }

  /* ------------------------------------------------------------------------
     Browser autosave (IndexedDB)
     ------------------------------------------------------------------------ */

  const Store = (() => {
    let dbp = null;
    function db() {
      if (!dbp) {
        dbp = new Promise((res, rej) => {
          const r = indexedDB.open('mixtape-editor', 1);
          r.onupgradeneeded = () => {
            r.result.createObjectStore('kv');
            r.result.createObjectStore('files');
          };
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error);
        });
      }
      return dbp;
    }
    async function tx(stores, mode, fn) {
      const d = await db();
      return new Promise((res, rej) => {
        const t = d.transaction(stores, mode);
        const out = fn(t);
        t.oncomplete = () => res(out);
        t.onerror = () => rej(t.error);
        t.onabort = () => rej(t.error);
      });
    }
    return {
      get: k => tx('kv', 'readonly', t => t.objectStore('kv').get(k)).then(r => r.result),
      set: (k, v) => tx('kv', 'readwrite', t => { t.objectStore('kv').put(v, k); }),
      del: k => tx('kv', 'readwrite', t => { t.objectStore('kv').delete(k); }),
      putFile: (path, blob) => tx('files', 'readwrite', t => { t.objectStore('files').put(blob, path); }),
      deleteFile: path => tx('files', 'readwrite', t => { t.objectStore('files').delete(path); }),
      getFile: path => tx('files', 'readonly', t => t.objectStore('files').get(path)).then(r => r.result),
      allFiles: () => tx('files', 'readonly', t => {
        const s = t.objectStore('files');
        return { keys: s.getAllKeys(), values: s.getAll() };
      }).then(r => new Map(r.keys.result.map((k, i) => [k, r.values.result[i]]))),
      clear: () => tx(['kv', 'files'], 'readwrite', t => {
        t.objectStore('kv').clear();
        t.objectStore('files').clear();
      }),
    };
  })();

  async function autosave(p) {
    await Store.set('project', { meta: p.meta, text: p.text, dirty: p.dirty, dirName: p.dirName, pending: [...p.pending] });
    await Store.set('dirHandle', p.dirHandle || null);
  }

  // Replace everything in browser storage with this project (after open / new)
  async function replaceAutosave(p, onProgress = () => {}) {
    await Store.clear();
    await autosave(p);
    const files = [...p.files];
    for (let i = 0; i < files.length; i++) {
      onProgress(i, files.length);
      await Store.putFile(files[i][0], files[i][1]);
    }
  }

  async function restore(defaults) {
    const saved = await Store.get('project');
    if (!saved) return null;
    const p = wrap(normalizeMeta(saved.meta, defaults), saved.text || '', await Store.allFiles());
    p.dirty = !!saved.dirty;
    p.dirName = saved.dirName || '';
    p.pending = new Set(saved.pending || []);
    try { p.dirHandle = (await Store.get('dirHandle')) || null; } catch {}
    return p;
  }

  return {
    AUDIO_RE, IMAGE_RE,
    create, normalizeMeta, nextSongId, uniquePath, normalizePath, isRelative,
    urlFor, revokeUrls, putFile, deleteFile,
    parseSongName, readTags,
    entriesFromDirHandle, entriesFromFileList, entriesFromZip, fromEntries,
    writeToDir, isProjectDirOrEmpty, toZip, slug, readable,
    autosave, replaceAutosave, restore,
  };
})();
