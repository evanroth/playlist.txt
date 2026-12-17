/* ==========================================================================
   playlist.txt reader — the page people receive when you share a playlist
   ==========================================================================

   Loaded by the editor but never run there: export.js copies READER_CSS and
   the source of readerMain() (via Function.prototype.toString) into each
   exported page. So readerMain must be fully self-contained — no references
   to anything outside its own body.

   The exported page provides:
     #mixtape-data   JSON { title, author, style, songs: [{ id, title, artist,
                     src | embed, type }], tracks: { ID: { song, color } } }
     #text           the pre-rendered text with data-track / data-keyword spans
     #audio-<id>     (single-file export only) base64 audio, decoded on demand
   ========================================================================== */

const READER_CSS = `
:root {
  --bg: #ffffff;
  --ink: #2b2418;
  --ink-soft:  color-mix(in srgb, var(--ink) 62%, var(--bg));
  --ink-faint: color-mix(in srgb, var(--ink) 42%, var(--bg));
  --rule:      color-mix(in srgb, var(--ink) 16%, var(--bg));
  --hover:     color-mix(in srgb, var(--ink) 6%, transparent);
  --serif: 'Iowan Old Style', 'Charter', 'Palatino', 'Georgia', serif;
  --sans: -apple-system, BlinkMacSystemFont, 'Helvetica Neue', 'Inter', sans-serif;
  --mono: 'Iosevka', 'SF Mono', 'Menlo', monospace;
}
* { box-sizing: border-box; }
html, body {
  margin: 0; padding: 0;
  background: var(--bg); color: var(--ink);
  font-family: var(--serif); font-size: 18px; line-height: 1.7;
  -webkit-font-smoothing: antialiased;
  overflow-x: hidden;
}

/* Gate: title + play (unlocks audio) */
#gate {
  position: fixed; inset: 0; z-index: 100;
  background: var(--bg);
  display: flex; align-items: center; justify-content: center;
  transition: opacity 0.6s;
}
#gate.hidden { opacity: 0; pointer-events: none; }
.gate-inner { text-align: center; max-width: 480px; padding: 20px; }
#gate-title { font-family: var(--text-font, var(--serif)); font-size: 36px; font-weight: 700; margin: 0 0 8px; letter-spacing: -0.01em; line-height: 1.2; }
#gate-author { font-family: var(--text-font, var(--serif)); font-style: italic; color: var(--ink-soft); margin: 0 0 36px; font-size: 17px; }
#gate-play {
  background: transparent; border: 1px solid var(--ink); color: var(--ink);
  padding: 12px 32px; cursor: pointer;
  font-family: var(--sans); font-size: 12px; letter-spacing: 0.22em; text-transform: uppercase;
  transition: background 0.2s, color 0.2s;
}
#gate-play:hover:not(:disabled) { background: var(--ink); color: var(--bg); }
#gate-play:disabled { opacity: 0.5; cursor: wait; }
.gate-hint { margin-top: 28px; font-family: var(--sans); font-size: 11px; letter-spacing: 0.06em; color: var(--ink-faint); }

/* Now playing */
#marquee {
  position: fixed; top: 0; left: 0; right: 0; height: 30px; z-index: 20;
  background: var(--bg); border-bottom: 1px solid var(--rule); overflow: hidden;
  font-family: var(--sans); font-size: 11px; letter-spacing: 0.18em; text-transform: uppercase; color: var(--ink-soft);
}
#marquee-inner { display: inline-block; white-space: nowrap; padding-left: 100%; animation: scroll-marquee 28s linear infinite; line-height: 30px; }
@keyframes scroll-marquee { from { transform: translateX(0); } to { transform: translateX(-100%); } }

/* Layout */
main#layout { display: grid; grid-template-columns: 280px 1fr; padding-top: 30px; min-height: 100vh; }
aside#sidebar {
  position: fixed; top: 30px; left: 0; bottom: 0; width: 280px;
  padding: 40px 28px 80px; overflow-y: auto; z-index: 5;
  border-right: 1px solid var(--rule); background: var(--bg);
}
.sidebar-heading { font-family: var(--sans); font-size: 10px; letter-spacing: 0.22em; text-transform: uppercase; color: var(--ink-faint); margin: 0 0 20px; font-weight: 500; }

/* Playlist */
#playlist { list-style: none; padding: 0; margin: 0; }
.playlist-item {
  /* reach across the sidebar's right padding so the playing shade meets the scrollbar */
  padding: 10px 28px 10px 14px; margin: 0 -28px 4px 0; cursor: pointer;
  border-left: 2px solid transparent; transition: border-color 0.25s;
  --track-color: transparent; --vol: 0;
  user-select: none; position: relative; overflow: hidden; isolation: isolate;
}
.playlist-item::after {
  content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 100%;
  background: var(--track-color, transparent); opacity: 0.18;
  transform-origin: bottom; transform: scaleY(var(--vol, 0));
  pointer-events: none; z-index: 0;
}
.playlist-item:hover { background: var(--hover); }
.playlist-item.linked { border-left-color: var(--track-color); }
.playlist-item.selected { border-left-color: var(--ink-soft) !important; }
.playlist-item.playing .song-title { font-style: italic; }
.song-line { display: flex; align-items: baseline; gap: 10px; position: relative; z-index: 1; }
.song-num { font-family: var(--mono); font-size: 11px; color: var(--ink-faint); min-width: 18px; }
.song-title { font-size: 15px; color: var(--ink); }
.song-artist { font-size: 12px; color: var(--ink-soft); margin-left: 28px; font-style: italic; position: relative; z-index: 1; }
.playlist-item.unavailable { opacity: 0.45; cursor: default; }
.playlist-item.loading .song-title::after {
  content: ' · loading';
  font-family: var(--sans); font-size: 10px; letter-spacing: 0.12em; text-transform: uppercase;
  color: var(--ink-faint); font-style: normal;
  animation: loading-pulse 1.2s ease-in-out infinite;
}
@keyframes loading-pulse { 50% { opacity: 0.35; } }

/* Transport */
#transport { display: flex; justify-content: center; gap: 2px; padding: 16px 0 0; border-top: 1px solid var(--rule); margin-top: 20px; }
#transport button {
  display: flex; align-items: center; justify-content: center;
  background: none; border: none; font-size: 13px; line-height: 1;
  color: var(--ink-soft); cursor: pointer; padding: 6px 10px; border-radius: 2px;
}
#transport button:hover { color: var(--ink); background: var(--hover); }

/* Text */
/* The first line of text lines up with the top of the PLAYLIST heading (both 40px down) */
#text-pane { grid-column: 2; padding: 40px 60px 160px; max-width: 840px; }
#text { padding: 0 84px 80px; min-height: 80vh; font-family: var(--text-font, var(--serif)); font-size: var(--font-body, 19px); line-height: var(--line-height, 1.75); }
#text h1, #text h2, #text h3 { font-family: var(--text-font, var(--serif)); font-weight: 700; margin-top: 1.6em; margin-bottom: 0.6em; letter-spacing: -0.01em; }
#text h1 { font-size: var(--font-h1, 32px); margin-top: 0.3em; }
#text h2 { font-size: var(--font-h2, 24px); margin-top: 2em; }
#text h3 { font-size: 1.05em; text-transform: uppercase; letter-spacing: 0.08em; color: var(--ink-soft); }
#text p { margin: 0 0 1.2em; }
#text > :first-child, #text > :first-child > img:first-child { margin-top: 0; }
#text p::after { content: ''; display: table; clear: both; }
#text blockquote { border-left: 2px solid var(--ink-faint); margin: 1.4em 0; padding: 0 0 0 1.2em; color: var(--ink-soft); font-style: italic; }
#text hr { border: none; text-align: center; margin: 2.4em 0; }
#text hr::before { content: '· · ·'; color: var(--ink-faint); letter-spacing: 0.5em; }
#text img { max-width: 100%; display: block; margin: 2em auto; border: 1px solid var(--rule); }
#text img.float-right { float: right; max-width: 42%; margin: 0.4em 0 1em 1.6em; }
#text img.float-left  { float: left;  max-width: 42%; margin: 0.4em 1.6em 1em 0; }
#text a { color: inherit; }

/* Passages + keywords */
[data-track] {
  --track-color: #cccccc;
  background: color-mix(in srgb, var(--track-color) 22%, transparent);
  box-shadow: inset 0 -2px 0 color-mix(in srgb, var(--track-color) 85%, transparent);
  border-radius: 2px;
  box-decoration-break: clone; -webkit-box-decoration-break: clone;
}
[data-keyword] {
  --track-color: #aaaaaa;
  background: color-mix(in oklab, var(--track-color) 65%, black);
  color: #fffaf0;
  padding: 1px 5px; border-radius: 2px; font-weight: 600;
  box-decoration-break: clone; -webkit-box-decoration-break: clone;
}
body[data-tone="dark"] [data-keyword] { background: var(--track-color); color: #16171b; }

#overlay-svg { position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; pointer-events: none; z-index: 4; }
/* waveform trails sit behind the text: body is see-through, html keeps the page colour */
body { background: transparent; }
#wave { position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; pointer-events: none; z-index: -1; }

@media (max-width: 820px) {
  main#layout { grid-template-columns: 1fr; }
  /* Phones: no playlist column, just the text with the waveforms under it. The
     playlist is still there, unseen, and keeps scrolling to the playing song:
     its rows are where the waveforms run across the screen. */
  aside#sidebar { visibility: hidden; pointer-events: none; }
  #text-pane { grid-column: 1; padding: 24px 16px 140px; max-width: none; }
  #text { padding: 16px 0; }
  #overlay-svg { display: none; }
}
`;

/* --------------------------------------------------------------------------
   Waveform trails: each playing song draws its waveform from its playlist row
   out across the page, newest sound at the left, scrolling right over time.
   Height follows the song's current volume. Like readerMain, this is copied
   into exports with toString(), so it must not use anything outside itself.

   opts:
     canvas            fixed, full-viewport canvas behind the text
     getVoices()       [{ song, time, vol }] for each sounding element
                       (time = playback position in s, vol = 0..1)
     rowFor(song)      { x, y } where the trail starts, or null to hide it
     clip()            { top, bottom } vertical range trails may occupy
     colorFor(song)    CSS color of the song
     peaksFor(song)    { data: Uint8Array, rate } amplitude envelope, or null
   -------------------------------------------------------------------------- */
function mixtapeWaveform(opts) {
  const SPEED = 60;        // px per second the trail moves right
  const HEIGHT = 26;       // px from the centre line at full amplitude + volume
  const ALPHA = 0.5;       // over the page; reads darker than the 22% highlight tint
  const canvas = opts.canvas;
  const ctx = canvas.getContext('2d');
  const trails = new Map(); // song -> [{ t: wall ms, a: 0..1 }], oldest first
  let raf = 0;

  function amplitude(song, time) {
    const p = opts.peaksFor(song);
    if (!p || !p.data.length) return 0;
    const f = time * p.rate;
    const i = Math.floor(f);
    if (i < 0 || i >= p.data.length) return 0;
    const a = p.data[i], b = p.data[Math.min(i + 1, p.data.length - 1)];
    return (a + (b - a) * (f - i)) / 255;
  }

  function frame(now) {
    raf = 0;
    const dpr = window.devicePixelRatio || 1;
    const w = window.innerWidth, h = window.innerHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // record: the loudest element per song (a song can sound in two passages)
    const loudest = new Map();
    for (const v of opts.getVoices()) {
      if (!loudest.has(v.song) || loudest.get(v.song).vol < v.vol) loudest.set(v.song, v);
    }
    loudest.forEach((v, song) => {
      if (!trails.has(song)) trails.set(song, []);
      trails.get(song).push({ t: now, a: amplitude(song, v.time) * Math.max(0, Math.min(1, v.vol)) });
    });

    // forget what has scrolled off the right edge
    const maxAge = (w / SPEED) * 1000 + 500;
    trails.forEach((pts, song) => {
      while (pts.length && now - pts[0].t > maxAge) pts.shift();
      if (!pts.length) trails.delete(song);
    });

    const clip = opts.clip();
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, clip.top, w, clip.bottom - clip.top);
    ctx.clip();
    trails.forEach((pts, song) => {
      const row = opts.rowFor(song);
      if (!row || pts.length < 2) return;
      ctx.beginPath();
      for (let i = pts.length - 1; i >= 0; i--) {          // top edge, newest (left) to oldest
        const x = row.x + ((now - pts[i].t) / 1000) * SPEED;
        ctx.lineTo(x, row.y - pts[i].a * HEIGHT);
      }
      for (let i = 0; i < pts.length; i++) {               // bottom edge back again
        const x = row.x + ((now - pts[i].t) / 1000) * SPEED;
        ctx.lineTo(x, row.y + pts[i].a * HEIGHT);
      }
      ctx.closePath();
      ctx.globalAlpha = ALPHA;
      ctx.fillStyle = opts.colorFor(song);
      ctx.fill();
    });
    ctx.restore();

    if (loudest.size || trails.size) raf = requestAnimationFrame(frame);
  }

  return {
    // call whenever something may have started playing; the loop stops itself when idle
    wake() { if (!raf) raf = requestAnimationFrame(frame); },
    clear() { trails.clear(); ctx.clearRect(0, 0, canvas.width, canvas.height); },
  };
}

function readerMain() {
  const data = JSON.parse(document.getElementById('mixtape-data').textContent);
  const songs = data.songs;
  const tracks = data.tracks;
  const songById = id => songs.find(s => s.id === id);
  const text = document.getElementById('text');
  const $ = id => document.getElementById(id);

  let started = false;
  let currentTop = null;
  let currentLoading = false;
  const audios = {};   // songId -> HTMLAudioElement, only while the song is wanted (see updateAudio).
                       // One per song: a song bound to two passages must not play twice over itself.
  const urls = {};     // songId -> playable URL
  const pool = [];     // spare elements (unlocked by the play click), reused for new songs
  const saved = {};    // songId -> playback position when its element was released

  // Loading policy. Browsers keep a media element's connection open even when
  // it's paused and fully loaded, and stop serving new media requests once ~6
  // are open — so only MAX_OPEN songs may hold an element at a time:
  //  - audible songs (loaded fully);
  //  - up to PREFETCH upcoming passages within AHEAD viewport heights, loaded
  //    just enough to start instantly (preload drops to 'metadata');
  //  - everything else is released at once (position remembered; going back
  //    reloads from the browser cache).
  const AHEAD = 1.5, PREFETCH = 2, MAX_OPEN = 4;

  // Two play modes:
  //  manual — the default: whatever passage is on screen plays, driven by scrolling.
  //  auto   — entered with ■ (or space while music plays). It starts stopped;
  //           ▶ or space then plays the playlist in order, each song once, with
  //           the page scrolling through each song's passage as it plays.
  //           Any scrolling by the reader returns to manual.
  let mode = 'manual';
  let autoIndex = -1;      // playlist index auto mode is on
  let autoEl = null;       // the element playing it (null when stopped)
  let autoPlaying = false;
  let autoGen = 0;         // bumped to cancel stale 'ended' handlers
  let lastSetY = null;     // where *we* last scrolled the page, to tell it from the reader scrolling

  /* ---------------- style ---------------- */
  const st = data.style;
  document.documentElement.style.setProperty('--bg', st.bgColor);
  document.documentElement.style.setProperty('--ink', st.textColor);
  document.documentElement.style.setProperty('--text-font', st.fontStack);
  document.body.dataset.tone = st.tone;
  text.style.setProperty('--font-body', st.fontBody + 'px');
  text.style.setProperty('--font-h1', st.fontH1 + 'px');
  text.style.setProperty('--font-h2', st.fontH2 + 'px');

  text.style.setProperty('--line-height', st.lineHeight || 1.75);
  text.querySelectorAll('[data-track]').forEach(s => {
    const t = tracks[s.dataset.track];
    if (t) s.style.setProperty('--track-color', t.color);
  });
  text.querySelectorAll('[data-keyword]').forEach(s => {
    const t = tracks[s.dataset.keyword];
    if (t) s.style.setProperty('--track-color', t.color);
  });
  $('gate-title').textContent = data.title || 'playlist';
  $('gate-author').textContent = data.author || '';
  $('gate-author').hidden = !data.author;

  /* ---------------- audio sources ---------------- */
  function songUrl(id) {
    if (urls[id]) return urls[id];
    const s = songById(id);
    if (!s) return null;
    if (s.embed) {
      const el = document.getElementById('audio-' + id);
      if (!el) return null;
      const bin = atob(el.textContent.trim());
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      urls[id] = URL.createObjectURL(new Blob([bytes], { type: s.type || 'audio/mpeg' }));
      el.textContent = ''; // the decoded copy is all we need now
    } else {
      urls[id] = s.src || null;
    }
    return urls[id];
  }

  function audioFor(songId) {
    if (audios[songId]) return audios[songId];
    const url = songUrl(songId);
    if (!url) return null;
    const a = pool.pop() || new Audio();
    if (!a.__ready) {
      a.__ready = true;
      a.addEventListener('canplay', scheduleScroll);
      // a failed or stalled load gets a few more tries instead of staying silent
      a.addEventListener('error', () => {
        if (!a.__song || audios[a.__song] !== a || (a.__retries || 0) >= 3) return;
        a.__retries = (a.__retries || 0) + 1;
        setTimeout(() => { if (audios[a.__song] === a) a.load(); }, 1000 * a.__retries);
      });
    }
    a.__song = songId;
    a.__retries = 0;
    a.__since = performance.now();
    a.__kicks = 0;
    a.__want = false;
    a.preload = 'auto';
    a.loop = true;
    a.volume = 0;
    a.src = url;
    if (saved[songId]) {
      const at = saved[songId];
      a.addEventListener('loadedmetadata', () => {
        if (audios[songId] === a) try { a.currentTime = at % (a.duration || Infinity); } catch {}
      }, { once: true });
    }
    audios[songId] = a;
    return a;
  }

  // Stop downloading a song nobody is near; keep the element for reuse
  function release(songId) {
    const a = audios[songId];
    if (!a || a === autoEl) return;
    saved[songId] = a.currentTime || saved[songId] || 0;
    a.pause();
    a.__song = null;
    a.removeAttribute('src');
    a.load();
    delete audios[songId];
    pool.push(a);
  }

  // A few samples of silence; playing it inside the click unlocks an element
  // for later use (Safari only lets elements play that were started by a gesture)
  function silentWav() {
    const n = 64, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, n * 2, true);
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }

  /* ---------------- gate ---------------- */
  // Every visit starts at the top: no restoring an old scroll position on reload
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

  const play = $('gate-play');
  play.disabled = false;
  play.textContent = '▶ play';
  play.addEventListener('click', () => {
    $('gate').classList.add('hidden');
    window.scrollTo({ top: 0, behavior: 'instant' });
    started = true;
    // Unlock elements inside this click: spares get a blip of silence; songs
    // already loading ahead are started muted, then paused unless now wanted
    const silent = silentWav();
    const spares = Math.min(Object.keys(tracks).length, 6) + 2;
    for (let i = 0; i < spares; i++) {
      const a = new Audio(silent);
      a.play().then(() => { if (!a.__song) a.pause(); }).catch(() => {});
      pool.push(a);
    }
    Object.values(audios).forEach(a => {
      const v = a.volume;
      a.volume = 0;
      a.play().then(() => { if (!a.__want) a.pause(); else a.volume = v; }).catch(() => {});
    });
    setTimeout(scheduleScroll, 50);
    // Re-check twice a second: a passage the reader stopped on still starts once
    // its song has loaded, even without another scroll
    setInterval(() => { if (!document.hidden) updateAudio(); }, 500);
  });

  /* ---------------- playlist ---------------- */
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const ol = $('playlist');
  songs.forEach((song, i) => {
    const li = document.createElement('li');
    li.className = 'playlist-item';
    li.dataset.song = song.id;
    if (!song.src && !song.embed) li.classList.add('unavailable');
    li.innerHTML = `
      <div class="song-line"><span class="song-num">${String(i + 1).padStart(2, '0')}</span>
      <span class="song-title">${esc(song.title || 'untitled')}</span></div>
      <div class="song-artist">${esc(song.artist || '—')}</div>`;
    const color = Object.values(tracks).find(t => t.song === song.id)?.color;
    if (color) { li.classList.add('linked'); li.style.setProperty('--track-color', color); }
    li.addEventListener('click', () => {
      if (li.classList.contains('unavailable')) return;
      playAuto(i);
    });
    ol.appendChild(li);
  });

  /* ---------------- scroll-driven audio ---------------- */
  let raf = false;
  function scheduleScroll() {
    if (raf) return;
    raf = true;
    requestAnimationFrame(() => { raf = false; updateAudio(); updateKeywordLines(); });
  }

  // A passage spanning several paragraphs is one span per paragraph; measure it
  // as one block (first top to last bottom) so the gaps between don't dip.
  function passageRects() {
    const rects = {};
    text.querySelectorAll('[data-track]').forEach(span => {
      const r = span.getBoundingClientRect();
      const o = rects[span.dataset.track];
      rects[span.dataset.track] = o ? { top: Math.min(o.top, r.top), bottom: Math.max(o.bottom, r.bottom) } : { top: r.top, bottom: r.bottom };
    });
    return rects;
  }

  function updateAudio() {
    if (mode === 'auto') { autoTick(); return; }
    const vh = window.innerHeight;
    const full = vh * 0.17;
    const range = vh * (0.20 + (st.fadeBuffer / 100) * 0.70);
    const vol = {}, dist = {}, ahead = {};
    Object.entries(passageRects()).forEach(([id, r]) => {
      const d = r.bottom < 0 ? -r.bottom : r.top > vh ? r.top - vh : 0; // px off screen
      dist[id] = d;
      if ((r.top + r.bottom) / 2 > vh / 2) ahead[id] = true; // still to come, reading down
      if (d > 0) { vol[id] = 0; return; }
      // full volume while the passage crosses the middle of the screen; outside
      // it, fade with the distance from the middle to the passage's nearest edge
      const centre = vh / 2;
      const c = r.top <= centre && r.bottom >= centre ? 0 : Math.min(Math.abs(r.top - centre), Math.abs(r.bottom - centre));
      vol[id] = c <= full ? 1 : c >= range ? 0 : 1 - (c - full) / (range - full);
    });

    // Per song: the loudest / nearest of its passages (one player per song)
    let top = null, topV = 0;
    const sVol = {}, sDist = {}, sAhead = {};
    Object.keys(tracks).forEach(id => {
      const s = tracks[id].song, v = vol[id] || 0;
      if (v > topV) { topV = v; top = id; }
      sVol[s] = Math.max(sVol[s] || 0, v);
      sDist[s] = Math.min(sDist[s] ?? Infinity, dist[id] ?? Infinity);
      if (ahead[id]) sAhead[s] = true;
    });

    // Wanted = audible now, plus the nearest few coming up (load those ahead) —
    // but only once the audible ones have enough buffered, so they come first
    const ids = Object.keys(sVol);
    const want = new Set(ids.filter(id => sVol[id] > 0.03));
    const audibleReady = [...want].every(id => !audios[id] || audios[id].readyState >= 3);
    ids.filter(id => !want.has(id) && sAhead[id] && (audios[id] || audibleReady))
      .filter(id => sDist[id] < AHEAD * vh)
      .sort((a, b) => sDist[a] - sDist[b])
      .slice(0, Math.max(0, Math.min(PREFETCH, MAX_OPEN - want.size)))
      .forEach(id => want.add(id));

    const loadingSongs = new Set();
    ids.forEach(id => {
      const v = sVol[id];
      const s = id;
      if (want.has(id)) {
        const a = audioFor(id);
        if (!a) return;
        a.__want = v > 0.03;
        // load ahead only as much as needed to start; audible songs load fully
        const preload = a.__want || a.readyState < 3 ? 'auto' : 'metadata';
        if (a.preload !== preload) a.preload = preload;
        // Watchdog: browsers sometimes leave a media request hanging with no
        // data at all. After 3 s of nothing, restart it (a few times at most).
        if (a.readyState === 0 && a.networkState === HTMLMediaElement.NETWORK_LOADING &&
            performance.now() - a.__since > 3000 && a.__kicks < 3) {
          a.__kicks++;
          a.__since = performance.now();
          a.load();
          if (a.__want && started) a.play().catch(() => {});
        }
        if (!started) return; // loading ahead before the play click is fine; playing isn't
        a.volume = Math.max(0, Math.min(1, v)) * 0.85;
        if (a.__want && a.paused) a.play().catch(() => {});
        else if (!a.__want && !a.paused) a.pause();
        if (a.__want && v > 0.3 && a.readyState < 3) loadingSongs.add(s);
      } else if (audios[id]) {
        release(id);
      }
    });
    setVolumes(sVol, loadingSongs);
    if (wave) wave.wake();
    const topLoading = !!top && loadingSongs.has(tracks[top].song);
    if (top !== currentTop || topLoading !== currentLoading) { currentTop = top; currentLoading = topLoading; nowPlaying(); }
  }

  function setVolumes(bySong, loading = new Set()) {
    ol.querySelectorAll('.playlist-item').forEach(li => {
      const v = bySong[li.dataset.song] || 0;
      li.style.setProperty('--vol', v.toFixed(3));
      li.classList.toggle('playing', v > 0.03);
      li.classList.toggle('loading', loading.has(li.dataset.song));
    });
  }

  function nowPlaying() {
    const id = mode === 'auto' ? songs[autoIndex]?.id : (currentTop && tracks[currentTop]?.song);
    const s = id && songById(id);
    if (!s) { $('now-playing').textContent = ''; return; }
    const label = `${s.title || 'untitled'}${s.artist ? ' — ' + s.artist : ''}`;
    const what = mode === 'auto' ? (autoPlaying ? 'now playing' : 'stopped') : currentLoading ? 'loading' : 'now playing';
    $('now-playing').textContent = `${what} · ${label}    ·    ${label}    ·    ${label}    `;
    scrollPlaylistTo(ol.querySelector(`[data-song="${CSS.escape(id)}"]`));
  }

  function scrollPlaylistTo(li) {
    const sb = $('sidebar');
    if (!li || !sb) return;
    sb.scrollTo({ top: li.offsetTop + li.offsetHeight / 2 - sb.clientHeight / 2, behavior: 'smooth' });
  }

  /* ---------------- keyword lines ---------------- */
  function updateKeywordLines() {
    const svg = $('overlay-svg');
    svg.setAttribute('width', window.innerWidth);
    svg.setAttribute('height', window.innerHeight);
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    text.querySelectorAll('[data-keyword]').forEach(span => {
      const t = tracks[span.dataset.keyword];
      if (!t) return;
      const r = span.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight) return;
      const li = ol.querySelector(`[data-song="${CSS.escape(t.song)}"]`);
      if (!li) return;
      const l = li.getBoundingClientRect();
      const x1 = r.left, y1 = (r.top + r.bottom) / 2, x2 = l.right - 4, y2 = (l.top + l.bottom) / 2, mx = (x1 + x2) / 2;
      const ns = 'http://www.w3.org/2000/svg';
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', t.color);
      path.setAttribute('stroke-width', '1');
      path.setAttribute('opacity', '0.55');
      svg.appendChild(path);
      const dot = document.createElementNS(ns, 'circle');
      dot.setAttribute('cx', x2); dot.setAttribute('cy', y2); dot.setAttribute('r', '2.5');
      dot.setAttribute('fill', t.color); dot.setAttribute('opacity', '0.8');
      svg.appendChild(dot);
    });
  }

  /* ---------------- auto mode (play the playlist in order) ---------------- */
  function select(i) {
    ol.querySelectorAll('.playlist-item').forEach((li, j) => li.classList.toggle('selected', j === i));
  }

  // The song's passage track (a song can also have keyword-only tracks)
  function passageTrack(songId) {
    const ids = Object.keys(tracks).filter(t => tracks[t].song === songId);
    return ids.find(t => text.querySelector(`[data-track="${CSS.escape(t)}"]`)) || null;
  }

  // The playlist index of the song the reader is on right now
  function currentIndex() {
    if (mode === 'auto' && autoIndex >= 0) return autoIndex;
    const i = songs.findIndex(s => s.id === (currentTop && tracks[currentTop]?.song));
    return i >= 0 ? i : 0;
  }

  function ensureStarted() { if (!started) play.click(); }

  // Let go of the auto element: track elements go back to the scroll engine,
  // a one-off element (song with no passage) back to the spare pool
  function dropAutoEl() {
    ++autoGen;
    if (autoEl) {
      autoEl.pause();
      autoEl.loop = true;
      if (!Object.values(audios).includes(autoEl)) {
        autoEl.removeAttribute('src');
        autoEl.load();
        pool.push(autoEl);
      }
    }
    autoEl = null;
    autoPlaying = false;
  }

  // ■ (or space while music plays): silence, wait for ▶ or a scroll
  function stopToAuto() {
    const i = currentIndex();
    dropAutoEl();
    mode = 'auto';
    autoIndex = i;
    lastSetY = window.scrollY; // from here, a scroll of more than a few px is the reader's
    Object.values(audios).forEach(a => { a.__want = false; a.pause(); });
    select(i);
    ui();
  }

  function toManual() {
    if (mode === 'manual') return;
    dropAutoEl();
    mode = 'manual';
    autoIndex = -1;
    select(-1);
    ui();
    scheduleScroll();
  }

  function playAuto(i) {
    ensureStarted();
    while (i < songs.length && !songUrl(songs[i].id)) i++; // skip songs that can't play
    if (i >= songs.length) { stopToAuto(); return; }
    dropAutoEl();
    mode = 'auto';
    autoIndex = i;
    const song = songs[i].id;
    const a = audioFor(song);
    if (!a) { playAuto(i + 1); return; }
    // only this song (and the next, see autoTick) keeps a connection
    Object.keys(audios).forEach(id => { if (audios[id] !== a) release(id); });
    a.loop = false;
    a.preload = 'auto';
    a.volume = 0.85;
    a.currentTime = 0;
    autoEl = a;
    resumeAuto();
    select(i);
  }

  /* ---------------- idle → player mode ---------------- */
  // After IDLE_MS with no scrolling, touching or keys, the page carries on by
  // itself: the song that's playing keeps going from where it is (anything
  // else fades out), the page follows it, then the playlist plays in order.
  const IDLE_MS = 15000;
  let lastInput = performance.now();
  const touched = () => { lastInput = performance.now(); };
  ['wheel', 'touchstart', 'keydown', 'pointerdown'].forEach(ev => window.addEventListener(ev, touched, { passive: true, capture: true }));
  window.addEventListener('scroll', () => { if (mode === 'manual') touched(); }, { passive: true });

  // (stops as soon as the reader takes over again)
  function fadeTo(a, to, ms, done) {
    const from = a.volume, t0 = performance.now();
    const step = () => {
      if (mode !== 'auto') return;
      const k = Math.min(1, (performance.now() - t0) / ms);
      a.volume = Math.max(0, Math.min(1, from + (to - from) * k));
      if (k < 1) requestAnimationFrame(step); else if (done) done();
    };
    requestAnimationFrame(step);
  }

  function idleToAuto() {
    // the song to carry on with: the loudest one, else the next passage down the page
    let i = songs.findIndex(s => s.id === (currentTop && tracks[currentTop]?.song));
    if (i < 0) {
      const mid = window.innerHeight / 2;
      const below = Object.entries(passageRects()).filter(([, r]) => r.bottom > mid).sort((x, y) => x[1].top - y[1].top)[0];
      i = below ? songs.findIndex(s => s.id === tracks[below[0]].song) : -1;
    }
    if (i < 0) return;
    const a = audios[songs[i].id];
    if (!a || a.paused || a.readyState < 2) { playAuto(i); return; } // nothing sounding: start it fresh
    dropAutoEl();
    mode = 'auto';
    autoIndex = i;
    lastSetY = window.scrollY;
    Object.entries(audios).forEach(([id, o]) => {
      if (o === a) return;
      o.__want = false;
      if (o.paused) { release(id); return; }
      fadeTo(o, 0, 1500, () => { if (o !== autoEl && audios[id] === o) release(id); });
    });
    a.loop = false;
    a.preload = 'auto';
    autoEl = a;
    resumeAuto();
    fadeTo(a, 0.85, 1500);
    select(i);
  }

  setInterval(() => {
    if (started && mode === 'manual' && performance.now() - lastInput > IDLE_MS) idleToAuto();
  }, 1000);

  function pauseAuto() {
    ++autoGen;
    if (autoEl) autoEl.pause();
    autoPlaying = false;
    ui();
  }

  function resumeAuto() {
    const gen = ++autoGen;
    const a = autoEl;
    a.play().catch(() => {});
    a.addEventListener('ended', () => { if (gen === autoGen) playAuto(autoIndex + 1); }, { once: true });
    autoPlaying = true;
    ui();
    if (wave) wave.wake();
    if (!scrollRaf) scrollRaf = requestAnimationFrame(autoScroll);
  }

  // Keep the page moving through the playing song's passage: the point that is
  // as far down the passage as the song is through itself sits mid-screen.
  let scrollRaf = 0;
  function autoScroll() {
    scrollRaf = 0;
    if (mode !== 'auto' || !autoPlaying || !autoEl) return;
    const trackId = passageTrack(songs[autoIndex]?.id);
    const r = trackId && passageRects()[trackId];
    if (r) {
      const vh = window.innerHeight;
      const progress = autoEl.duration ? Math.min(1, autoEl.currentTime / autoEl.duration) : 0;
      const max = document.documentElement.scrollHeight - vh;
      const goal = Math.max(0, Math.min(max, window.scrollY + r.top + progress * (r.bottom - r.top) - vh / 2));
      const gap = goal - window.scrollY;
      if (Math.abs(gap) > 0.5) {
        window.scrollTo({ top: window.scrollY + (Math.abs(gap) < 2 ? gap : gap * 0.08), behavior: 'instant' });
        lastSetY = window.scrollY;
      }
    }
    scrollRaf = requestAnimationFrame(autoScroll);
  }

  // Twice a second in auto mode: keep a playing song going, and load the next one
  // near the end so it starts without a gap
  function autoTick() {
    setVolumes(autoPlaying && songs[autoIndex] ? { [songs[autoIndex].id]: 1 } : {});
    if (!autoPlaying || !autoEl) return;
    if (autoEl.paused && !autoEl.ended) autoEl.play().catch(() => {});
    const next = songs[autoIndex + 1];
    if (next && autoEl.duration && autoEl.duration - autoEl.currentTime < 20 && !audios[next.id]) {
      const n = audioFor(next.id);
      if (n) n.preload = 'auto';
    }
  }

  function next() { playAuto(Math.min(currentIndex() + (mode === 'auto' ? 1 : 0), songs.length - 1)); }
  function prev() {
    if (mode === 'auto' && autoEl && autoEl.currentTime > 3) { autoEl.currentTime = 0; return; }
    playAuto(Math.max(0, currentIndex() - (mode === 'auto' ? 1 : 0)));
  }

  // ▶/⏸ and space: music on → stop/pause; music off → play
  function playPause() {
    ensureStarted();
    if (mode === 'manual') stopToAuto();
    else if (autoPlaying) pauseAuto();
    else if (autoEl) resumeAuto();
    else playAuto(currentIndex());
  }

  function stopButton() {
    ensureStarted();
    stopToAuto();
  }

  function ui() {
    const musicOn = mode === 'manual' || autoPlaying;
    $('btn-playpause').textContent = musicOn ? '⏸' : '▶';
    $('btn-playpause').title = musicOn ? 'stop (space)' : 'play the playlist from here (space)';
    if (mode === 'auto') setVolumes(autoPlaying && songs[autoIndex] ? { [songs[autoIndex].id]: 1 } : {});
    nowPlaying();
  }

  $('btn-playpause').addEventListener('click', playPause);
  $('btn-stop').addEventListener('click', stopButton);
  $('btn-next').addEventListener('click', next);
  $('btn-prev').addEventListener('click', prev);
  document.addEventListener('keydown', e => {
    if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (!$('gate').classList.contains('hidden')) return;
    if (e.key === ' ') { e.preventDefault(); playPause(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); prev(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); next(); }
    else if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) toManual();
  });
  // The reader taking the scroll back: wheel/touch right away, scrollbar drags
  // via the scroll position not being the one we set
  window.addEventListener('wheel', () => { if (mode === 'auto') toManual(); }, { passive: true });
  window.addEventListener('touchmove', () => { if (mode === 'auto') toManual(); }, { passive: true });

  /* ---------------- waveform trails ---------------- */
  const peaks = {};
  const sidebar = $('sidebar');
  const wave = typeof mixtapeWaveform === 'function' && $('wave') && mixtapeWaveform({
    canvas: $('wave'),
    getVoices() {
      const out = [];
      const add = (song, a) => { if (a && !a.paused && song) out.push({ song, time: a.currentTime, vol: a.volume / 0.85 }); };
      Object.entries(audios).forEach(([song, a]) => add(song, a));
      return out;
    },
    rowFor(song) {
      const li = ol.querySelector(`[data-song="${CSS.escape(song)}"]`);
      if (!li) return null;
      const r = li.getBoundingClientRect();
      // phones: the playlist is hidden, so the trails start at the screen's edge
      const x = window.matchMedia('(max-width: 820px)').matches ? 0 : sidebar.getBoundingClientRect().right;
      return { x, y: r.top + r.height / 2 };
    },
    clip() { const r = sidebar.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; },
    colorFor(song) { return Object.values(tracks).find(t => t.song === song)?.color || '#888'; },
    peaksFor(song) {
      if (song in peaks) return peaks[song];
      const s = songById(song);
      peaks[song] = null;
      if (s && s.peaks) {
        const bin = atob(s.peaks);
        const env = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) env[i] = bin.charCodeAt(i);
        peaks[song] = { data: env, rate: data.peakRate || 40 };
      }
      return peaks[song];
    },
  });
  // For the editor's preview, which analyses waveforms after the page is open
  window.mixtapeReader = {
    addPeaks(songId, bytes) { peaks[songId] = { data: bytes, rate: data.peakRate || 40 }; },
  };

  // the audio update (scroll, ticker, transport) wakes the trails; this covers the rest
  if (wave) setInterval(() => wave.wake(), 1000);

  window.addEventListener('scroll', () => {
    if (mode === 'auto' && (lastSetY === null || Math.abs(window.scrollY - lastSetY) > 3)) toManual();
    scheduleScroll();
  }, { passive: true });
  ui();
  window.addEventListener('resize', scheduleScroll);
  $('sidebar').addEventListener('scroll', scheduleScroll, { passive: true });
  scheduleScroll();
}
