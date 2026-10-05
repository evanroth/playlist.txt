/* ==========================================================================
   playlist.txt — fonts a playlist can be set in
   ==========================================================================

   meta.fontFamily holds one of these keys. System fonts need nothing loaded;
   the others come from Google Fonts (bold + italic included where they exist).
   Shared with the exports so the reader shows the same font.
   ========================================================================== */

const Fonts = (() => {
  const LIST = [
    { key: 'iowan',             label: 'Iowan / Charter',   stack: "'Iowan Old Style', 'Charter', 'Palatino', 'Georgia', serif" },
    { key: 'georgia',           label: 'Georgia',           stack: "Georgia, 'Times New Roman', serif" },
    { key: 'palatino',          label: 'Palatino',          stack: "'Palatino', 'Palatino Linotype', 'Book Antiqua', serif" },
    { key: 'eb-garamond',       label: 'EB Garamond',       stack: "'EB Garamond', Garamond, serif",          google: 'EB+Garamond:ital,wght@0,400;0,700;1,400;1,700' },
    { key: 'lora',              label: 'Lora',              stack: "'Lora', Georgia, serif",                  google: 'Lora:ital,wght@0,400;0,700;1,400;1,700' },
    { key: 'libre-baskerville', label: 'Libre Baskerville', stack: "'Libre Baskerville', Baskerville, serif", google: 'Libre+Baskerville:ital,wght@0,400;0,700;1,400' },
    { key: 'system-sans',       label: 'System sans',       stack: "-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif" },
    { key: 'inter',             label: 'Inter',             stack: "'Inter', 'Helvetica Neue', Arial, sans-serif", google: 'Inter:wght@400;700' },
    { key: 'ibm-plex-sans',     label: 'IBM Plex Sans',     stack: "'IBM Plex Sans', 'Helvetica Neue', Arial, sans-serif", google: 'IBM+Plex+Sans:ital,wght@0,400;0,700;1,400;1,700' },
    { key: 'ibm-plex-mono',     label: 'IBM Plex Mono',     stack: "'IBM Plex Mono', Menlo, monospace",       google: 'IBM+Plex+Mono:ital,wght@0,400;0,700;1,400;1,700' },
    { key: 'courier-prime',     label: 'Courier Prime',     stack: "'Courier Prime', 'Courier New', monospace", google: 'Courier+Prime:ital,wght@0,400;0,700;1,400;1,700' },
  ];
  const DEFAULT = 'iowan';

  const byKey = key => LIST.find(f => f.key === key) || LIST.find(f => f.key === DEFAULT);

  function googleUrl(font) {
    return font.google ? `https://fonts.googleapis.com/css2?family=${font.google}&display=swap` : null;
  }

  // Adds the font's stylesheet once; returns its CSS font-family stack
  function use(key, doc = document) {
    const font = byKey(key);
    const url = googleUrl(font);
    if (url && !doc.querySelector(`link[data-font="${font.key}"]`)) {
      const link = doc.createElement('link');
      link.rel = 'stylesheet';
      link.href = url;
      link.dataset.font = font.key;
      doc.head.appendChild(link);
    }
    return font.stack;
  }

  return { LIST, DEFAULT, byKey, googleUrl, use };
})();
