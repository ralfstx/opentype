# Changelog

## Unreleased

### Fixed

- Special spaces that are missing in a font, such as the narrow no-break
  space (U+202F), are no longer shown as a missing glyph if the font has
  a normal space. They now use the glyph of the normal space with an
  adjusted advance. The en quad and em quad use the en space and em
  space if the font has them.

## 0.5.1 - 2026-12-27

### Fixed

- Subsets of fonts with CFF outlines could not be loaded by PDF viewers
  and other font readers if none of the included glyphs used a local
  subroutine of the font. This affected both `createSubset` and
  `createCffSubsetTable`. In some fonts, such as Inter 4.1, no glyph
  uses the subroutines, so that no subset could be loaded.

## 0.5.0 - 2026-12-25

### Added

- The new class `CffTable` reads the structure of the `CFF ` table of
  fonts with CFF outlines: the font name, the Top DICT and Private DICT,
  the charset, the charstrings of all glyphs, and the global and local
  subroutines. It is available as `font.tables.CFF`. The charstrings
  are not interpreted, and the font DICTs of CID-keyed fonts are not
  read.
- The new constant `CffOperators` names the entries of the Top DICT and
  Private DICT, e.g. `CffOperators.stdVW` for the standard vertical
  stem width.
- `createSubset` supports fonts with CFF outlines (`CFF ` table), except
  for CID-keyed fonts. The subset has CFF outlines as well.
- The new function `createCffSubsetTable` returns only the subset
  `CFF ` table of a font, in CID-keyed form, instead of a font file.
  CID-keyed fonts and glyphs built from other glyphs are not supported.

### Fixed

- Text shaping applied GSUB and GPOS features one after another, in a
  fixed order, instead of applying the lookups of all enabled features
  in the order defined by the font. For example, with `smcp` enabled,
  the `liga` feature could form an "ff" ligature before the small caps
  substitution was applied. Also, a lookup shared by several features
  was applied more than once.

### Changed

- `createSubset` keeps the order of the requested glyphs: the `.notdef`
  glyph comes first, then the requested glyphs, and then the glyphs
  that these are built from. This makes the new glyph IDs predictable,
  so that they can be assigned before the subset is created.

## 0.4.0 - 2026-10-18

### Added

- Support for formats 1 (glyph-based) and 2 (class-based) of GSUB
  lookup type 6 (chaining contextual substitution).
- Support for GPOS lookup type 6 (mark-to-mark attachment). This stacks
  combining marks, e.g. a circumflex and an acute on the same base
  glyph. Applied automatically via the `mkmk` feature.
- Support for GPOS lookup type 5 (mark-to-ligature attachment). This
  positions combining marks on ligatures, on the component they belong
  to, e.g. an acute between "f" and "i" on the "f" of the "fi"
  ligature. Applied automatically via the `mark` feature.
- Support for GPOS lookup types 7 (context positioning) and 8 (chaining
  context positioning) with all three formats. This enables contextual
  kerning, e.g. reduced kerning before glyphs with combining marks.
- The new method `HmtxTable.getMetric()` returns the horizontal metrics
  of a glyph, including glyphs that share the last advance width.
- New `Font` properties `capHeight`, `xHeight`, `italicAngle`, `bbox`,
  `style`, and `weight`. If the OS/2 table does not provide cap height
  and x-height, they are measured from the outlines of the "H" and "x"
  glyphs in fonts with TrueType outlines, otherwise they are undefined.

### Fixed

- Text shaping assigned an advance width of zero to glyphs beyond the
  `numberOfHMetrics` entries of the `hmtx` table instead of the last
  advance width. This affected mainly monospaced fonts.
- Subsets created with the `keepHinting` option kept the glyph
  instructions but not the `cvt `, `fpgm`, and `prep` tables they depend
  on, so renderers applied hinting with wrong values. These tables and
  the `gasp` table are now included.
- The table directory of subset fonts was not sorted by tag, as the
  OpenType spec requires. Strict font parsers could fail to find tables.
- Text shaping failed for fonts with a GSUB or GPOS subtable in an
  unsupported format or with invalid data. Such subtables are now
  skipped.
- Mark glyphs, such as combining accents, now have an advance of zero,
  like in other shaping engines. Marks with an advance width in the
  `hmtx` table moved the following glyphs and misplaced stacked marks.
- Class-based GPOS pair adjustments were applied to glyphs not covered
  by the subtable, which resulted in wrong kerning in some fonts.
- Combining marks were not positioned when another mark preceded them
  on the same base glyph, unless the font's `mark` lookups ignore marks.
- Font data passed as a `Uint8Array` view into a larger buffer, such as
  a pooled Node.js `Buffer`, was misread, and subsets carried along the
  unused part of the write buffer, inflating them up to twice their
  size.

### Changed

- Subset fonts contain only a single `cmap` subtable, which makes them
  smaller.

### Breaking changes

- Node.js 20 or later is required.

## 0.3.0 - 2026-04-02

### Added

- Support for the `GDEF` table. The new `GdefTable` class provides
  glyph classification, mark attachment classes, and mark glyph sets
  used by OpenType layout processing.
- Support for the legacy `kern` table. Fonts that don't have kerning in
  the `GPOS` table now get kerning applied from the `kern` table.
- Support for GSUB lookup type 3 (alternate substitution). This enables
  character variant features (`cv01`–`cv99`) and stylistic alternates
  (`salt`).
- Support for GSUB lookup type 5 (context substitution) with all three
  formats (glyph-based, class-based, and coverage-based rules). This
  enables context-dependent glyph composition, such as replacing `i`
  with a dotless variant before combining marks (`ccmp`).
- Support for GSUB lookup type 6 (chaining contextual substitution) with
  format 3 (coverage-based rules). This enables context-dependent
  features such as fractions (`frac`) and contextual alternates (`calt`).
- Support for GSUB lookup type 7 (extension substitution). This supports
  fonts with large GSUB tables that require extension lookups to
  reference subtables.
- Support for GPOS lookup type 4 (mark-to-base attachment). This
  positions combining marks such as accents relative to base glyphs
  (e.g. é, ñ, ü). Applied automatically via the `mark` feature.
- Support for GPOS lookup type 9 (extension positioning). This supports
  fonts with large GPOS tables that require extension lookups to
  reference subtables.

### Breaking changes

- `FsSelection` values (bit masks for the OS/2 `fsSelection` field) are
  now upper case, e.g. `ITALIC`, to align with the spec.

## 0.2.0 - 2026-01-17

### Added

- The new class `TextShaper` has been introduced, along with the types
  `ShapeOptions`, `GlyphRun`, and `ShapedGlyph`.

### Fixed

- The `maxp` table of subset fonts incorrectly set all limits to zero.

### Breaking changes

- The `subsetFont` function was renamed to `createSubset`.
- The return type of `createSubset` was changed to `SubsetResult`, which
  includes the subset font as `Uint8Array` and the mapping of original
  to subset glyph IDs.

## 0.1.0 - 2025-12-29

First published version.
