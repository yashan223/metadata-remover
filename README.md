# Image & PDF metadata remover

Remove EXIF, GPS, XMP, IPTC, AI prompts and content-credential data from images, and document info plus XMP from PDFs. Runs fully in your browser. Nothing is uploaded.

## Use

1. Choose or drop your files (JPEG, PNG, WebP, PDF).
2. Download the clean copies.

## How it works

- Images are redrawn on a blank canvas and saved again, so only the pixels are kept.
- PDFs are parsed and rebuilt from their objects: the document info dictionary is emptied, the XMP metadata stream is replaced with an empty XMP packet, encryption is refused, and the cross-reference table and file ID are regenerated.

## Files

- `index.html` – markup
- `style.css` – styles
- `js/utils.js` – small shared helpers
- `js/images.js` – image metadata detection and canvas cleaning
- `js/pdf.js` – PDF parser, cleaner and rewriter
- `js/ui.js` – list rendering, downloads and events

## Notes

- JPEG and WebP are re-compressed, so file size changes slightly.
- Other image formats are saved as PNG.
- Rebuilt PDFs are written uncompressed, so they can be larger than the original. Text, images, fonts, links and form fields are preserved.
- Encrypted PDFs are skipped. Standalone attachments, embedded files, annotations, document JavaScript and PDF/A-specific piece info are left as they are; use a dedicated PDF sanitiser if you need those removed.
