# The manual PDF (from 0.6.12)

The manual is the Claude Doc "Nova Relay User Manual". Its pictures can't come through the Doc's own PDF export, so the
shipped `nova-remote/Nova Relay User Manual.pdf` (and `public/manual.pdf`) is made here:

1. Export the Doc's tab as HTML.
2. `node tools/manual/render.js <that.html> "nova-remote/Nova Relay User Manual.pdf"`
   - pictures: `images/`, matched to the Doc's blob ids in `images.json` (a picture added to the Doc needs its file and a line here);
   - fonts: the app's own (Saira Condensed, Barlow, Martian Mono; SIL Open Font License, texts in `fonts/`);
   - contents: the Doc's Contents list becomes a contents page; each entry is matched to the heading with the same words, renders twice to find its page (needs pdfinfo/pdftotext), and jumps there when clicked.

Pictures are retaken at EVERY print (Ferris, Dec 6: "Make sure manual photos stay updated as versions change"):

1. `bash tools/manual/retake.sh` (needs the app's fonts installed: fc-list shows Saira Condensed, Barlow, Martian Mono).
   It runs `shots/shoot.js` on the current prototype (sample setup, wireless/presets/warnings and faders off,
   "prototype" label hidden, fixed levels, numbered callouts on the main screen and the strip), writes
   `images/*.jpg` (JPEG 88; the phone shot 780 px wide) and prints how much each picture changed.
2. Put the new pictures in the Doc too: upload `images/*.jpg` as assets to the Doc's artifact, create a blob for
   each, replace each picture's paragraph with `![alt](blob/<new id>)` (same alt text), and write the new ids into
   `images.json`. render.js stops if a picture in the Doc has no file here.
3. A page whose layout changed enough that a callout points at the wrong thing: fix its marks in `shots/shoot.js`
   first. A new page or feature worth a picture: add a shot to shoot.js, a file name here, and the picture to the Doc.
