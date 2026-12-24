# DejaVu Sans (test fixture only)

`DejaVuSans.ttf`, version 2.37 (the exact file of the `fonts-dejavu-core` 2.37 Debian
package, sha256 `b4c632e3cdf9acc7f28758fb5a323c8524d7fc6660d46904d9b6cbe2809c419c`),
vendored so `tests/fixtures/alert-sample-image.mjs` renders its fictional bank-alert
text with the same glyphs on any machine, offline.

`DejaVu Sans` is a derivative of the Bitstream Vera fonts, released under a
permissive licence that permits redistribution:
<https://dejavu-fonts.github.io/License>.

The app itself ships Plus Jakarta Sans and never touches this file: only the OCR test
fixture (and the smoke check through it) reads it.
