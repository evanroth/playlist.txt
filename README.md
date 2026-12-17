# playlist.txt

Writing set to music. Bind songs to passages of text; as a reader scrolls,
each passage's song fades in and the next one crossfades over it.

Everything runs in the browser. Nothing is uploaded: songs stay on your
computer until you choose to export and share.

## Run the editor

Open `editor/index.html` in a browser, or serve the folder:

```
cd editor && python3 -m http.server 8766
```

then visit http://localhost:8766. Chrome and Edge can save straight into a
project folder; every browser can save and open a project as a `.zip`. Work is
also backed up in the browser automatically.

## Writing and binding

- Add songs by dropping audio files on the playlist (or **+ add songs**).
- Highlight text and drag a song onto it to bind a passage. Passages can span
  paragraphs; drag their start/end markers to adjust, click a marker to remove.
- **add keyword** marks a word that points to a song (drawn as a line to the
  playlist). Drop a different song on a keyword to point it elsewhere.
- Settings: title, author, page and text colors, font, sizes, fade overlap.
- **preview** shows the reader's experience.

## Project format

A project is a folder (or a `.zip` of one):

```
mixtape.json   title, author, settings, songs (playlist order), tracks
text.md        markdown; passages are <span data-track="ID">, keywords <span data-keyword="ID">
songs/         audio files
images/        images referenced from text.md
```

## Sharing

**export ▾** makes a reader-only copy with no editing tools:

- **single file (.html)**: text, songs, images and font in one file that opens
  offline with a double-click.
- **web folder (.zip)**: `index.html` with `songs/`, `images/` and `fonts/`,
  using relative paths only, so it works opened locally or uploaded as-is to
  any static host.

Whoever publishes an export is responsible for having the rights to share the
music in it.

## Code

| file | role |
|---|---|
| `editor/index.html`, `app.js` | editor UI: text, binding, playlist, preview, saving |
| `editor/project.js` | project model, browser autosave (IndexedDB), folder and zip I/O |
| `editor/export.js` | sharing exports |
| `editor/reader.js` | the reader page; its source is embedded into each export |
| `editor/fonts.js` | font choices |
| `editor/style.css`, `editor.css` | styles |

## License

MIT, see [LICENSE](LICENSE).
