# OCR language data (offline)

The two Tesseract language models the alert capture reads bank e-mail screenshots with,
vendored so the app never downloads anything at runtime (see `src/lib/alert-ocr.ts`):

- `spa.traineddata.gz` — Spanish
- `eng.traineddata.gz` — English

Source: the [tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast) repository,
branch `main`, downloaded 2026-12-23. `tessdata_fast` is the fast integer LSTM build
(what tesseract.js serves by default for LSTM-only use); the slightly lower accuracy
versus the "best" models is accepted because the capture only pre-fills the form and the
user confirms every field. The files are gzipped (the loader expects
`<lang>.traineddata.gz`); `gzip -dc <file>` restores the original `.traineddata`.

Licence: Apache-2.0 (see `LICENSE.txt` in the tessdata_fast repository).

To verify a download:

```
sha256sum spa.traineddata.gz eng.traineddata.gz
```

Expected (of the gzipped files, 2026-12-23):

```
269fbfef006d0f33c205965490e11b5ffc40762036c83c3168f2f527424662d9  spa.traineddata.gz
8d40f46e35db30c6b0ee10dca831f528479bb12dbaf8d887bd656fe12a8066d2  eng.traineddata.gz
```

Of the restored originals:

```
6f2e04d02774a18f01bed44b1111f2cd7f3ba7ac9dc4373cd3f898a40ea6b464  spa.traineddata
7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2  eng.traineddata
```
