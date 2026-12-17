/* ==========================================================================
   playlist.txt — exports for sharing (reader only, no editing UI)
   ==========================================================================

   singleFile(p)  one .html with text, songs (base64), images and font inside
   webFolder(p)   a .zip: index.html + songs/ images/ fonts/ + README.txt,
                  relative paths only, so it works opened from disk or uploaded
                  as-is to any folder on a web server

   Both build the page from reader.js (READER_CSS + readerMain's source).
   Songs that can't be read are left out and reported, never fatal.
   ========================================================================== */

const Exporter = (() => {
  const AUDIO_TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac' };

  const ext = path => (path.match(/\.([a-z0-9]+)$/i) || [, ''])[1].toLowerCase();
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  // JSON that can sit inside <script> without ending it early
  const scriptJson = v => JSON.stringify(v).replace(/</g, '\\u003c');

  /* Waveform envelopes: PEAK_RATE loudness values per second, 0–255 each.
     Decoded once per file (cached), so preview and exports share the work. */
  const PEAK_RATE = 40;
  const peakCache = new WeakMap();

  let peakQueue = Promise.resolve(); // one decode at a time: a decoded song is ~100 MB

  function peaksFor(blob) {
    if (!peakCache.has(blob)) {
      const job = peakQueue.then(() => computePeaks(blob)).catch(() => null);
      peakQueue = job;
      peakCache.set(blob, job);
    }
    return peakCache.get(blob);
  }

  async function computePeaks(blob) {
    const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const buf = await new Ctx(1, 1, 44100).decodeAudioData(await blob.arrayBuffer());
    const chans = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
    const step = buf.sampleRate / PEAK_RATE;
    const out = new Uint8Array(Math.ceil(buf.duration * PEAK_RATE));
    for (let i = 0; i < out.length; i++) {
      const start = Math.floor(i * step), end = Math.min(chans[0].length, Math.floor((i + 1) * step));
      let peak = 0;
      for (const ch of chans) for (let j = start; j < end; j += 4) { const v = Math.abs(ch[j]); if (v > peak) peak = v; }
      out[i] = Math.min(255, Math.round(peak * 255));
    }
    return out;
  }

  function toBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  async function addPeaks(p, songs, onProgress) {
    for (let i = 0; i < songs.length; i++) {
      const blob = p.files.get(p.meta.songs.find(s => s.id === songs[i].id)?.file);
      if (!blob || !(songs[i].src || songs[i].embed)) continue;
      onProgress(`analysing songs for waveforms… ${i + 1}/${songs.length}`);
      const peaks = await peaksFor(blob);
      if (peaks) songs[i].peaks = toBase64(peaks);
    }
  }

  function dataUrl(blob) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => rej(r.error);
      r.readAsDataURL(blob);
    });
  }

  function luminance(hex) {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  // Unique, server-safe names: "07-cannibal-ox-iron-galaxy.mp3"
  function safeSongNames(songs) {
    const used = new Set();
    const out = new Map();
    songs.forEach((s, i) => {
      const base = `${String(i + 1).padStart(2, '0')}-${Project.slug(`${s.artist} ${s.title}`) || 'song'}`;
      let name = `${base}.${ext(s.file) || 'mp3'}`;
      for (let n = 2; used.has(name); n++) name = `${base}-${n}.${ext(s.file) || 'mp3'}`;
      used.add(name);
      out.set(s.id, 'songs/' + name);
    });
    return out;
  }

  /* The text, rendered from markdown with images pointed at `imageSrc(path)` */
  async function renderText(p, imageSrc) {
    const tpl = document.createElement('template');
    tpl.innerHTML = marked.parse(p.text || '');
    splitBlockSpans(tpl.content);
    // Reader-only: drop keywords that point nowhere and passages with no song
    tpl.content.querySelectorAll('[data-keyword]').forEach(k => {
      const t = p.meta.tracks[k.dataset.keyword];
      if (!t || !t.song) k.replaceWith(...k.childNodes);
    });
    tpl.content.querySelectorAll('[data-track]').forEach(s => {
      const t = p.meta.tracks[s.dataset.track];
      if (!t || !t.song) s.replaceWith(...s.childNodes);
    });
    tpl.content.querySelectorAll('[data-track], [data-keyword]').forEach(s => {
      s.removeAttribute('style');
      s.removeAttribute('class');
    });
    for (const img of tpl.content.querySelectorAll('img')) {
      const src = img.getAttribute('src');
      if (!Project.isRelative(src)) continue;
      const path = Project.normalizePath(src);
      const blob = p.files.get(path);
      const out = blob && (await Project.readable(blob)) ? await imageSrc(path, blob) : null;
      if (out) img.setAttribute('src', out);
      else img.remove();
    }
    const div = document.createElement('div');
    div.appendChild(tpl.content);
    return div.innerHTML;
  }

  /* Google fonts: embed the font files so the page works offline */
  async function fontCss(font, mode) {
    const url = Fonts.googleUrl(font);
    if (!url) return { css: '', files: [] };
    try {
      let css = await (await fetch(url)).text();
      const files = [];
      const urls = [...new Set([...css.matchAll(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/g)].map(m => m[1]))];
      for (let i = 0; i < urls.length; i++) {
        const blob = await (await fetch(urls[i])).blob();
        let ref;
        if (mode === 'inline') {
          ref = await dataUrl(blob);
        } else {
          ref = `fonts/${font.key}-${i + 1}.${ext(urls[i]) || 'woff2'}`;
          files.push([ref, blob]);
        }
        css = css.split(urls[i]).join(ref);
      }
      return { css, files };
    } catch {
      // offline while exporting: fall back to loading it from Google when viewed
      return { css: '', files: [], link: url };
    }
  }

  function pageData(p, songs) {
    const m = p.meta;
    const tracks = {};
    Object.entries(m.tracks).forEach(([id, t]) => { if (t.song) tracks[id] = { song: t.song, color: t.color }; });
    return {
      title: m.title, author: m.author,
      style: {
        bgColor: m.bgColor, textColor: m.textColor, tone: luminance(m.bgColor) < 0.25 ? 'dark' : 'light',
        fontStack: Fonts.byKey(m.fontFamily).stack,
        fontBody: m.fontBody, lineHeight: m.lineHeight, fontH1: m.fontH1, fontH2: m.fontH2, fadeBuffer: m.fadeBuffer,
      },
      songs, tracks, peakRate: PEAK_RATE,
    };
  }

  // The page, as an array of parts (audio is huge — never one giant string)
  function page(p, { textHtml, data, font, audioParts = [] }) {
    const title = esc(p.meta.title || 'playlist');
    // what search engines and link previews show: the page title (falls back
    // to the title) and the description, which isn't shown on the page
    const pageTitle = (p.meta.seoTitle || '').trim() || p.meta.title || 'playlist';
    const desc = (p.meta.description || '').trim();
    const ld = { '@context': 'https://schema.org', '@type': 'Article', headline: pageTitle };
    if (desc) ld.description = desc;
    if (p.meta.author) ld.author = { '@type': 'Person', name: p.meta.author };
    return [
      `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8">\n<meta name="viewport" content="width=device-width, initial-scale=1.0">\n`,
      `<title>${esc(pageTitle)}</title>\n`,
      desc ? `<meta name="description" content="${esc(desc)}">\n` : '',
      `<meta property="og:type" content="article">\n<meta property="og:title" content="${esc(pageTitle)}">\n`,
      desc ? `<meta property="og:description" content="${esc(desc)}">\n` : '',
      `<meta name="twitter:card" content="summary">\n`,
      `<script type="application/ld+json">${scriptJson(ld)}</script>\n`,
      font.link ? `<link rel="stylesheet" href="${esc(font.link)}">\n` : '',
      font.css ? `<style>\n${font.css}\n</style>\n` : '',
      `<style>${READER_CSS}</style>\n</head>\n<body>\n`,
      `<div id="gate"><div class="gate-inner"><h1 id="gate-title">${title}</h1><p id="gate-author"></p>`,
      `<button id="gate-play" disabled>loading…</button><p class="gate-hint">best with headphones on a laptop · scroll to play</p></div></div>\n`,
      `<div id="marquee"><div id="marquee-inner"><span id="now-playing"></span></div></div>\n`,
      `<main id="layout">\n<aside id="sidebar"><h2 class="sidebar-heading">playlist</h2><ol id="playlist"></ol>\n`,
      `<div id="transport"><button id="btn-prev" title="previous">⏮</button><button id="btn-playpause" title="play / pause">▶</button><button id="btn-stop" title="stop">■</button><button id="btn-next" title="next">⏭</button></div></aside>\n`,
      `<section id="text-pane"><article id="text" class="prose">\n${textHtml}\n</article></section>\n</main>\n`,
      `<svg id="overlay-svg" xmlns="http://www.w3.org/2000/svg"></svg>\n<canvas id="wave"></canvas>\n`,
      `<script type="application/json" id="mixtape-data">${scriptJson(data)}</script>\n`,
      ...audioParts,
      `<script>\n${mixtapeWaveform.toString()}\n(${readerMain.toString()})();\n</script>\n</body>\n</html>\n`,
    ];
  }

  /* One .html file with everything inside */
  async function singleFile(p, onProgress = () => {}) {
    const failed = [];
    const songs = [];
    const audioParts = [];
    const list = p.meta.songs;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      onProgress(`packing songs… ${i + 1}/${list.length}`);
      const blob = p.files.get(s.file);
      const entry = { id: s.id, title: s.title, artist: s.artist };
      if (blob && (await Project.readable(blob))) {
        const url = await dataUrl(blob);
        entry.embed = true;
        entry.type = AUDIO_TYPES[ext(s.file)] || blob.type || 'audio/mpeg';
        audioParts.push(`<script type="application/octet-stream" id="audio-${esc(s.id)}">`, url.slice(url.indexOf(',') + 1), `</script>\n`);
      } else {
        failed.push(s.file);
      }
      songs.push(entry);
    }
    await addPeaks(p, songs, onProgress);
    onProgress('packing images and font…');
    const textHtml = await renderText(p, async (path, blob) => dataUrl(blob));
    const font = await fontCss(Fonts.byKey(p.meta.fontFamily), 'inline');
    const parts = page(p, { textHtml, data: pageData(p, songs), font, audioParts });
    return { blob: new Blob(parts, { type: 'text/html' }), name: `${Project.slug(p.meta.title) || 'playlist'}.html`, failed };
  }

  /* A folder (zipped) that works locally and on any web server */
  async function webFolder(p, onProgress = () => {}) {
    const failed = [];
    const folder = Project.slug(p.meta.title) || 'playlist';
    const zip = new JSZip();
    const root = zip.folder(folder);
    const names = safeSongNames(p.meta.songs);
    const songs = [];
    for (const s of p.meta.songs) {
      const blob = p.files.get(s.file);
      const entry = { id: s.id, title: s.title, artist: s.artist };
      if (blob && (await Project.readable(blob))) {
        entry.src = names.get(s.id);
        root.file(entry.src, blob);
      } else {
        failed.push(s.file);
      }
      songs.push(entry);
    }
    await addPeaks(p, songs, onProgress);
    const imageNames = new Map(); // project path -> exported name (an image used twice is packed once)
    const textHtml = await renderText(p, async (path, blob) => {
      if (imageNames.has(path)) return imageNames.get(path);
      const base = `images/${Project.slug(path.replace(/^images\//, '').replace(/\.[^.]+$/, '')) || 'image'}`;
      const taken = new Set(imageNames.values());
      let name = `${base}.${ext(path) || 'jpg'}`;
      for (let n = 2; taken.has(name); n++) name = `${base}-${n}.${ext(path) || 'jpg'}`;
      imageNames.set(path, name);
      root.file(name, blob);
      return name;
    });
    onProgress('packing font…');
    const font = await fontCss(Fonts.byKey(p.meta.fontFamily), 'files');
    font.files.forEach(([name, blob]) => root.file(name, blob));
    root.file('index.html', new Blob(page(p, { textHtml, data: pageData(p, songs), font }), { type: 'text/html' }));
    root.file('README.txt', readme(p, folder));
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' }, m => onProgress(`making .zip… ${Math.round(m.percent)}%`));
    return { blob, name: `${folder}-web.zip`, failed };
  }

  /* The editor's preview: the same page, but songs and images point at the
     project's files (blob URLs) and the font is linked rather than embedded.
     Waveforms are handed in later as they're analysed (mixtapeReader.addPeaks). */
  async function preview(p) {
    const songs = p.meta.songs.map(s => ({
      id: s.id, title: s.title, artist: s.artist,
      src: p.files.has(s.file) ? Project.urlFor(p, s.file) : null,
    }));
    const textHtml = await renderText(p, async path => Project.urlFor(p, path));
    const link = Fonts.googleUrl(Fonts.byKey(p.meta.fontFamily));
    return page(p, { textHtml, data: pageData(p, songs), font: { css: '', files: [], link } }).join('');
  }

  function readme(p, folder) {
    return `${p.meta.title || 'playlist'}${p.meta.author ? ' — ' + p.meta.author : ''}
${'='.repeat(40)}

A playlist.txt: writing set to music. Songs fade in and out as you scroll.

TO OPEN ON YOUR COMPUTER
  Open index.html in a web browser (double-click it).
  Keep the songs/, images/ and fonts/ folders next to it.

TO PUT IT ON A WEBSITE
  Upload this whole folder ("${folder}") as it is to any folder on your web
  server, e.g. https://example.com/${folder}/ — then visit that address.
  It needs no server setup, database or build step; any static host works.

ABOUT THE MUSIC
  Whoever publishes this folder is responsible for having the rights to
  share the songs in it.
`;
  }

  // Rough size before exporting (base64 makes embedded audio ~4/3 larger)
  function estimate(p, kind) {
    let bytes = 0;
    p.files.forEach(b => { bytes += b.size; });
    return kind === 'single' ? bytes * 4 / 3 : bytes;
  }

  return { singleFile, webFolder, preview, estimate, peaksFor, PEAK_RATE };
})();
