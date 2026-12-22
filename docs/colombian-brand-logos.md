# Colombian brand logos

`src/lib/brand-map.ts` used lettered fallbacks for the Colombian brands. The household
asked for the real logos. This file records where every artwork file came from, its
license, and the rules every file must keep passing.

## How the artwork enters the repo

Each logo was downloaded from Wikimedia Commons into its own scratch folder, then
sanitised by a mechanical pass before being embedded in `src/lib/brand-artwork/<slug>.ts`
(same field shape as the `@thesvg/icons` modules: `slug`, `title`, `hex`, `svg`).
The pass never touched the artwork geometry: it only stripped editor metadata
(Inkscape/Illustrator namespaces, `metadata`, `title`, `DOCTYPE`, Illustrator
`switch`/`foreignObject` private data), inlined CSS classes and `style` props into
attributes, dropped every attribute outside a whitelist (drawing props only), and
renumbered `id`s with the brand slug as prefix (`bancolombia-1`, …) so two logos can
never collide on one page.

The sanitised subset — enforced by `tests/lib/brand-artwork.test.ts` on every file:

- drawing elements only: `svg`, `g`, `path`, `rect`, `circle`, `ellipse`, `polygon`,
  `defs`, `linearGradient`, `radialGradient`, `stop`, `clipPath`, `mask`;
- no `script`, no event attributes (`on*`), no `foreignObject`, no `image`/`use`/`text`;
- no `data:` URIs, no external `href`/`url()` — only in-document `#` fragments;
- no `<style>`; ids unique and prefixed with the brand slug;
- a `viewBox` and no fixed pixel size (`brandEntrySvg` injects the render size).

Nothing was drawn, traced or invented: brands with no genuine SVG keep the lettered
fallback (a first letter on a disc of the brand's colour) exactly as before.

## Per-brand record

All retrieved 2026-12-22 from Wikimedia Commons. Every logo is a trademark of its
owner; the files are used to identify the brand in the picker, the auto-detection and
the global search, not to suggest endorsement. Most Commons text logos are
"PD-textlogo" (the mark is too simple to carry copyright; trademark rights remain
with the owner).

| Brand (`slug`) | Source file | License | Notes |
| --- | --- | --- | --- |
| Bancolombia (`bancolombia`) | [File:Bancolombia logo.svg](https://commons.wikimedia.org/wiki/File:Bancolombia_logo.svg) | Public domain (PD-textlogo) | Grupo Bancolombia wordmark + flag; the Commons copy had no `viewBox`, derived from its declared size |
| Nequi (`nequi`) | [File:Nequi Colombia logo.svg](https://commons.wikimedia.org/wiki/File:Nequi_Colombia_logo.svg) | CC BY-SA 4.0 (uploader: "Nequi") | Dark wordmark + pink dot; on a dark background it is low-contrast, kept genuine rather than recoloured |
| Banco de Bogotá (`banco-de-bogota`) | [File:Banco de Bogotá logo.svg](https://commons.wikimedia.org/wiki/File:Banco_de_Bogot%C3%A1_logo.svg) | Public domain (PD-textlogo) | Wordmark + orange flamingo isotype |
| Banco de Occidente (`banco-de-occidente`) | [File:Banco de Occidente logo.svg](https://commons.wikimedia.org/wiki/File:Banco_de_Occidente_logo.svg) | Public domain (PD-textlogo) | Wordmark + blue diamond isotype |
| Banco Popular (`banco-popular`) | [File:Banco Popular (Colombia) logo.svg](https://commons.wikimedia.org/wiki/File:Banco_Popular_(Colombia)_logo.svg) | Public domain (PD-textlogo) | Green isotype + wordmark; a 2016 variant also exists on Commons, the longer-standing mark was used |
| AV Villas (`av-villas`) | [File:Banco AV Villas logo.svg](https://commons.wikimedia.org/wiki/File:Banco_AV_Villas_logo.svg) | Public domain (PD-textlogo) | Red isotype + wordmark |
| Caja Social (`caja-social`) | [File:Banco Caja Social logo.svg](https://commons.wikimedia.org/wiki/File:Banco_Caja_Social_logo.svg) | Public domain (PD-textlogo) | Multicolour burst isotype + wordmark |
| Scotiabank Colpatria (`scotiabank`) | [File:Scotiabank logo.svg](https://commons.wikimedia.org/wiki/File:Scotiabank_logo.svg) | Public domain (PD-textlogo) | Red wordmark |
| Falabella (`falabella`) | [File:Falabella Icono.svg](https://commons.wikimedia.org/wiki/File:Falabella_Icono.svg) | Public domain (PD-textlogo) | The "f." isotype (preferred over the wordmark for the 13–35 px render size) |
| Claro (`claro`) | [File:Claro.svg](https://commons.wikimedia.org/wiki/File:Claro.svg) | Public domain (PD-textlogo) | Red sphere isotype, square |
| Tigo (`tigo`) | [File:Logo Tigo.svg](https://commons.wikimedia.org/wiki/File:Logo_Tigo.svg) | Public domain (PD-textlogo) | Blue "tigo" wordmark; Illustrator private data stripped, artwork untouched |
| Rappi (`rappi`) | [File:Rappi logo.svg](https://commons.wikimedia.org/wiki/File:Rappi_logo.svg) | Public domain (PD-textlogo) | Orange script wordmark |
| DiDi (`didi`) | [File:DiDi Logo.svg](https://commons.wikimedia.org/wiki/File:DiDi_Logo.svg) | Public domain (PD-textlogo) | Orange "D" isotype + wordmark |

## Lettered fallbacks kept (no genuine SVG available)

- **Davivienda** (`davivienda`): Commons has [File:Davivienda Logo.png](https://commons.wikimedia.org/wiki/File:Davivienda_Logo.png) (public domain) but no SVG. A raster cannot be embedded under the rules (no `data:` URIs) and converting it would mean redrawing, so the fallback stays.
- **Daviplata** (`daviplata`): nothing on Commons.
- **Lulo** (`lulo`): nothing on Commons.

The banks' own sites (nequi.co, daviplata.com, bancopopular.com.co, avvillas.com.co,
davivienda.com…) sit behind Incapsula bot challenges from this machine, so Commons was
the only source used. If someone later finds a genuine, license-clean SVG for the three
fallback brands, it goes through the same download → sanitise → test pipeline.
