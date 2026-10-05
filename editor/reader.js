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
  --bg: #f4efe6;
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
  padding: 10px 0 10px 14px; margin-bottom: 4px; cursor: pointer;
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

/* Transport */
#transport { display: flex; justify-content: center; gap: 2px; padding: 16px 0 0; border-top: 1px solid var(--rule); margin-top: 20px; }
#transport button {
  display: flex; align-items: center; justify-content: center;
  background: none; border: none; font-size: 13px; line-height: 1;
  color: var(--ink-soft); cursor: pointer; padding: 6px 10px; border-radius: 2px;
}
#transport button:hover { color: var(--ink); background: var(--hover); }

/* Text */
#text-pane { grid-column: 2; padding: 60px 60px 160px; max-width: 840px; }
#text { padding: 80px 84px; min-height: 80vh; font-family: var(--text-font, var(--serif)); font-size: var(--font-body, 19px); line-height: 1.75; }
#text h1, #text h2, #text h3 { font-family: var(--text-font, var(--serif)); font-weight: 700; margin-top: 1.6em; margin-bottom: 0.6em; letter-spacing: -0.01em; }
#text h1 { font-size: var(--font-h1, 32px); margin-top: 0.3em; }
#text h2 { font-size: var(--font-h2, 24px); margin-top: 2em; }
#text h3 { font-size: 1.05em; text-transform: uppercase; letter-spacing: 0.08em; color: var(--ink-soft); }
#text p { margin: 0 0 1.2em; }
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

@media (max-width: 820px) {
  main#layout { grid-template-columns: 1fr; }
  aside#sidebar { position: static; width: auto; border-right: none; border-bottom: 1px solid var(--rule); padding: 24px 16px; max-height: 220px; }
  #text-pane { padding: 24px 16px 140px; max-width: none; }
  #text { padding: 16px 0; }
  #overlay-svg { display: none; }
}
`;

function readerMain() {
  const data = JSON.parse(document.getElementById('mixtape-data').textContent);
  const songs = data.songs;
  const tracks = data.tracks;
  const songById = id => songs.find(s => s.id === id);
  const text = document.getElementById('text');
  const $ = id => document.getElementById(id);

  let started = false;
  let currentTop = null;
  const audios = {};   // trackId -> HTMLAudioElement (created when first needed)
  const urls = {};     // songId -> playable URL
  const pool = [];     // elements unlocked by the play click, handed out later

  let tIndex = -1, tSong = null, tPlaying = false, tPaused = false, tEl = null, tGen = 0, tAdhoc = null;
  let suppressScrollStop = false;

  /* ---------------- style ---------------- */
  const st = data.style;
  document.documentElement.style.setProperty('--bg', st.bgColor);
  document.documentElement.style.setProperty('--ink', st.textColor);
  document.documentElement.style.setProperty('--text-font', st.fontStack);
  document.body.dataset.tone = st.tone;
  text.style.setProperty('--font-body', st.fontBody + 'px');
  text.style.setProperty('--font-h1', st.fontH1 + 'px');
  text.style.setProperty('--font-h2', st.fontH2 + 'px');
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

  function audioFor(trackId) {
    if (audios[trackId]) return audios[trackId];
    const t = tracks[trackId];
    const url = t && songUrl(t.song);
    if (!url) return null;
    const a = pool.pop() || new Audio();
    a.src = url;
    a.loop = true;
    a.volume = 0;
    a.preload = 'auto';
    audios[trackId] = a;
    return a;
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
  const play = $('gate-play');
  play.disabled = false;
  play.textContent = '▶ play';
  play.addEventListener('click', () => {
    $('gate').classList.add('hidden');
    started = true;
    const silent = silentWav();
    const count = Math.max(Object.keys(tracks).length, 1) + 2;
    for (let i = 0; i < count; i++) {
      const a = new Audio(silent);
      a.play().then(() => a.pause()).catch(() => {});
      pool.push(a);
    }
    setTimeout(scheduleScroll, 50);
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
      if (!started) { play.click(); }
      select(i);
      playTransport();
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

  function updateAudio() {
    if (tPlaying || tPaused) { setVolumes(tSong ? { [tSong]: 1 } : {}); return; }
    const vh = window.innerHeight;
    const full = vh * 0.17;
    const range = vh * (0.20 + (st.fadeBuffer / 100) * 0.70);
    const vol = {};
    text.querySelectorAll('[data-track]').forEach(span => {
      const id = span.dataset.track;
      const r = span.getBoundingClientRect();
      if (r.bottom < 0 || r.top > vh) { if (vol[id] === undefined) vol[id] = 0; return; }
      const mid = (Math.max(r.top, 0) + Math.min(r.bottom, vh)) / 2;
      const d = Math.abs(mid - vh / 2);
      const v = d <= full ? 1 : d >= range ? 0 : 1 - (d - full) / (range - full);
      vol[id] = Math.max(vol[id] || 0, v);
    });
    const bySong = {};
    let top = null, topV = 0;
    Object.keys(tracks).forEach(id => {
      const v = vol[id] || 0;
      if (v > topV) { topV = v; top = id; }
      const s = tracks[id].song;
      bySong[s] = Math.max(bySong[s] || 0, v);
      if (!started) return;
      const a = v > 0.03 ? audioFor(id) : audios[id];
      if (!a) return;
      a.volume = Math.max(0, Math.min(1, v)) * 0.85;
      if (v > 0.03 && a.paused) a.play().catch(() => {});
      else if (v <= 0.03 && !a.paused) a.pause();
    });
    setVolumes(bySong);
    if (top !== currentTop) { currentTop = top; nowPlaying(); }
  }

  function setVolumes(bySong) {
    ol.querySelectorAll('.playlist-item').forEach(li => {
      const v = bySong[li.dataset.song] || 0;
      li.style.setProperty('--vol', v.toFixed(3));
      li.classList.toggle('playing', v > 0.03);
    });
  }

  function nowPlaying() {
    const id = (tPlaying || tPaused) ? tSong : (currentTop && tracks[currentTop]?.song);
    const s = id && songById(id);
    if (!s) { $('now-playing').textContent = ''; return; }
    const label = `${s.title || 'untitled'}${s.artist ? ' — ' + s.artist : ''}`;
    $('now-playing').textContent = `now playing · ${label}    ·    ${label}    ·    ${label}    `;
    if (!tPlaying) scrollPlaylistTo(ol.querySelector(`[data-song="${CSS.escape(id)}"]`));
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

  /* ---------------- transport (play the playlist in order) ---------------- */
  function select(i) {
    tIndex = i;
    tSong = songs[i]?.id || null;
    ol.querySelectorAll('.playlist-item').forEach((li, j) => li.classList.toggle('selected', j === i));
  }
  const trackForSong = id => Object.keys(tracks).find(t => tracks[t].song === id);

  function onEnd(a, gen) {
    a.addEventListener('ended', () => { if (gen === tGen) next(); }, { once: true });
  }

  function playTransport() {
    if (tIndex < 0 || !tSong) return;
    const gen = ++tGen;
    Object.values(audios).forEach(a => { a.pause(); a.loop = false; a.volume = 0; });
    if (tAdhoc) { tAdhoc.pause(); tAdhoc = null; }
    const trackId = trackForSong(tSong);
    let a = trackId && audioFor(trackId);
    if (!a) {
      const url = songUrl(tSong);
      if (!url) { next(); return; }
      a = tAdhoc = pool.pop() || new Audio();
      a.src = url;
    }
    a.loop = false;
    a.currentTime = 0;
    a.volume = 0.85;
    a.play().catch(() => {});
    onEnd(a, gen);
    tEl = a; tPlaying = true; tPaused = false;
    ui();
    if (trackId) {
      const span = text.querySelector(`[data-track="${CSS.escape(trackId)}"]`);
      if (span) {
        const r = span.getBoundingClientRect();
        suppressScrollStop = true;
        window.scrollTo({ top: window.scrollY + r.top + r.height / 2 - window.innerHeight / 2, behavior: 'smooth' });
        setTimeout(() => { suppressScrollStop = false; }, 700);
      }
    }
  }

  function pause() {
    ++tGen;
    if (tEl) tEl.pause();
    tPlaying = false; tPaused = true;
    ui();
  }

  function resume() {
    const gen = ++tGen;
    tEl.loop = false; tEl.volume = 0.85;
    tEl.play().catch(() => {});
    onEnd(tEl, gen);
    tPlaying = true; tPaused = false;
    ui();
  }

  function stop() {
    ++tGen;
    Object.values(audios).forEach(a => { a.pause(); a.currentTime = 0; a.loop = true; a.volume = 0; });
    if (tAdhoc) { tAdhoc.pause(); tAdhoc = null; }
    tPlaying = false; tPaused = false; tEl = null;
    ui();
    setVolumes({});
    scheduleScroll();
  }

  function next() {
    if (tIndex >= songs.length - 1) { stop(); return; }
    select(tIndex + 1);
    playTransport();
  }

  function prev() {
    if (tEl && tEl.currentTime > 3) { tEl.currentTime = 0; return; }
    if (tIndex <= 0) return;
    select(tIndex - 1);
    playTransport();
  }

  function ui() {
    $('btn-playpause').textContent = tPlaying ? '⏸' : '▶';
    if (tPlaying || tPaused) setVolumes(tSong ? { [tSong]: 1 } : {});
    nowPlaying();
  }

  $('btn-playpause').addEventListener('click', () => {
    if (tPlaying) pause();
    else if (tPaused && tEl) resume();
    else { if (tIndex < 0 && songs.length) select(0); playTransport(); }
  });
  $('btn-stop').addEventListener('click', stop);
  $('btn-next').addEventListener('click', next);
  $('btn-prev').addEventListener('click', prev);
  document.addEventListener('keydown', e => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); prev(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); next(); }
  });

  window.addEventListener('scroll', () => {
    if ((tPlaying || tPaused) && !suppressScrollStop) stop();
    scheduleScroll();
  }, { passive: true });
  window.addEventListener('resize', scheduleScroll);
  $('sidebar').addEventListener('scroll', scheduleScroll, { passive: true });
  scheduleScroll();
}
