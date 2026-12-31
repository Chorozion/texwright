# Changelog

## Unreleased

- `texwright watch` no longer misses a change made while the first render runs, or in the moment before a folder is being watched, which on macOS could lose a save made right after a render.

## 0.6.2 (2026-12-31)

- Slides: `::: stats`, `::: cards` and `::: steps` around a list draw large figures, cards and numbered steps, as shapes that can be edited in PowerPoint. PDF, Word and web pages set them in columns, and a Word file written by texwright gives them back when it is read. The new template `pitch` uses all three.
- Slides: `## Heading {.dark}` sets a slide light on the main color, and `footer:` in the front matter goes on every slide. It used to need a brand file.
- Slides with little on them are set larger and with more space, up to a fifth, unless the brand gives a `body-size`. A small table takes the slide's width, a chart beside text is taller, and the title slide has a short bar in the accent color.
- Pie and doughnut charts are drawn larger where the names beside them left them small, and long names take a third line first.
- A chart can read a CSV file in the document's folder: `data: sales.csv` with `x`, `y` and `series` naming columns, and `aggregate` for rows that share a place. A misspelled column is CHART001 with a fix, and rows added up without being asked for are CHART002.
- `::: columns` stands side by side in PDF, HTML and Word, and continues over pages. It used to be stacked everywhere but on slides. Figures and tables in a column stay in it.
- Page looks from front matter: `colors`, `title-align`, `heading-align`, `heading-rule` and `frame` (a border around every page), in PDF, HTML and Word. The new theme `elegant` is a book face with a centered title and headings in spaced capitals.
- `[text]{size=28pt}` sets words in any size (points, px, em, percent), in PDF, HTML, Word and slides. `\fontsize{28}{34}\selectfont` is followed now, and `{\Large words}` works in Markdown, where its braces used to be printed. A size or color that is none is reported; it used to be dropped. Text of 18 points or more needs a contrast of 3:1, as WCAG has it.
- `\vspace`, `\vfill`, `\smallskip`, `\medskip` and `\bigskip` take their room between paragraphs. They were ignored without a word. A Word file written by texwright gives them back when it is read, along with text sizes and empty columns.
- Centering works however it is asked for: `{align=center}`, `\begin{center}` around Markdown (its stars used to be printed), and in PDFs `<div align="center">`, `<p align="center">` and `<center>`.
- A line that is only `\hrulefill`, and one that ends in it, is drawn. Lines to sign on were missing from PDFs.
- Table rows stand a little apart when text in them wraps; the second line of a cell used to read as part of the next row. A document whose tables wrap a lot can run a page longer.
- The quality report knows a page border from a stray mark (VIS001).
- Templates for an invoice, a menu and a certificate, and a résumé with dates at the right margin.
- Tables: `{width=100%}`, `{.left}`, `{.right}`, and no blank band when every header cell is empty.
- `> [!note]` and its kin are callouts. The guide named them, but they were set as quotations that began with "[!note]".
- `\dotfill` and `\hrulefill` reach the right margin. In PDFs they shared the line with the space at its end and stopped halfway; in HTML nothing was drawn.
- `[text]{color=darkred}` takes color names, and Markdown output writes colored text that way.
- The MCP server introduces itself (`instructions`), and says that it makes résumés, invoices, menus and charts from CSV files.
- `repair` to PDF and the quality report take about a quarter less time on a long document, and somewhat less on a short one: drawn pages are read a pixel at a time instead of a color at a time, and a run of text no longer sets up anything of its own. What they report is unchanged.
- MCP: the steps of one repair share what was already laid out. The worker used to look at its memory after every step, and with a long document emptied its caches in between; it now looks once it has rested, or at three times the limit.

## 0.6.1 (2026-12-31)

- MCP: `render_document` and `repair_document` take the format from the ending of `output_path`, as the command line does. Without `to`, asking for report.docx used to write a PDF under that name and answer ok. A `to` that contradicts the ending, or an ending no output has (.doc), is refused with what to write instead.
- A label inside display math, `$$ E = mc^2 {#eq:energy} $$`, numbers the equation as one after the closing `$$` does. It was MATH001 with advice about a literal #. Elsewhere in a formula the hint says that it looks like a label, and where it goes.
- A reference is never repaired to a label of another kind: `@eq:period` became `@sec:period` when only the section existed, as a safe fix. A near name of the same kind is preferred; one of another kind is named in the hint and left to the writer.

## 0.6.0 (2026-12-30)

- Word files are read: `texwright report.docx -t md` writes Markdown with the pictures beside it, and PDF, HTML, PowerPoint and JSON work too. Headings, lists, tables with merged cells, captions, references, footnotes, formulas, charts, code and page setup come across; what has no equivalent is DOCX002, with how many and where. Tracked changes are read as accepted (DOCX003).
- Markdown is an output (`-t md`), from LaTeX and JSON as well as Word.
- `--template original.docx` (MCP `template`) writes into another Word file: its styles, theme, lists, page setup, headers and footers stay, and only the text is new.
- `texwright report doc.md` (MCP `quality_report`, API `quality()`) lays the document out, draws its pages and checks everything at once: pass or fail at a chosen strictness, a 0 to 100 score with the points each problem cost, and every finding with its page, box in points, source line and whether it was repaired, has an edit, or needs a person. `texwright schema report` prints the JSON's schema.
- Tables choose their column widths from what must not break (words, numbers, dates, math). A table still too wide breaks long addresses and identifiers at their separators, then gets less padding, then smaller type down to 7 pt with hyphenation, then a page turned sideways. Long tables, captioned or not, continue on the next page with their header; `\multirow` cells no longer run into the next group.
- Layout repair, on by default (`layout-repair: false`, `--no-layout-repair`): long tokens and formulas are broken, headings never end a page, one or two lines left over on a last page or before a page break are pulled back, a callout longer than a page goes on in a second box. Each repair is reported as LAY007.
- LAY008 reports elements that overlap, and LAY001 and LAY006 give the page and measure. VIS001 to VIS005 come from the drawn pixels (ink in the margins, blank pages, text over text or pictures, missing characters, unreadable text), A11Y003 to A11Y009 from the tree and pages; both appear in the quality report only.
- `texwright repair` looks at the drawn pages before and after, and tries a wider text area where the document sets none and something still sticks out.
- PDFs are tagged: headings, paragraphs, lists, tables with header cells, figures with their descriptions, formulas with their source, links and notes, in reading order, with running heads and repeated table headers left out. `tagged: false` turns it off. Small objects are packed together (object streams, which readers have handled since PDF 1.5), so a tagged file is about as large as an untagged one was. No PDF/UA claim is written.
- Notes in tables were counted more than once when the table was measured, so note numbers skipped (1, 6, 7). Each note is counted once.
- Markdown lists numbered `1)` keep the parenthesis.
- `texwright warm on` keeps a helper running between commands: a render that spends most of its time starting up takes a third of it or less. Off until asked for; it leaves after ten idle minutes, answers only the same user, and `texwright warm off` ends it, one that is still starting included.
- Files a document uses are read again only when they have changed; box copies, the PDF writer and the overlap check do less work.
- Commands start sooner: a check loads half the modules it did, since the Word, PowerPoint, slide and chart code now waits until something needs it. Words are shaped once per font and size, and a PDF's pages and fonts are compressed several at a time. The compiled code kept between runs now covers every format used, not only the first.
- Links inside a document work by label, as in pandoc: `[the method](#sec:method)` was dropped from the PDF, and now arrives, as does a heading's name written another way (`#My-Section`). A link to nothing is REF001 at its line, with the nearest name as a fix. It used to pass `check` and the quality report in silence.
- Bold that shows its stars is reported: `**` never closed, and `** word**` or `**Note: **` with a space on the inner side, which has a fix. `2 ** 3`, `**kwargs` and significance stars are left alone.
- A table row with a cell missing is noted (TBL001), and so is a picture asked for wider than the page (LAY007).
- pandoc's bracketed spans are read: `[text]{.underline}`, `{.smallcaps}`, `{.mark}`, `{color="#c00"}` and `{#name}`. Attributes after a link (`{target="_blank"}`, `{:target="_blank"}`) are read and left out. All of these used to be printed as written.
- Long documents: the note about a paragraph's lone line searched the whole text again for each one; 150 pages take about an eighth less time. The command line keeps its index of installed fonts between runs and reads only changed files again.
- `bench/rivals/` puts one mistake at a time into the same report for texwright, Typst and pandoc, and times all three.
- Glyph bounds, outlines and CFF subsetting also exist in Rust (`native/`), shipped as one small WebAssembly file for every system. It gives the same results as the TypeScript, which takes over wherever it can't run; `TEXWRIGHT_NATIVE=off` turns it off.
- `npm run bench:suite` measures every output, the Word and PowerPoint packages, the quality scores, how many deliberate mistakes are caught and repaired, and times, and compares two runs. Its first run found that a code block left open before another one went unreported; it is MD001 now.
- `pagetitle:` gives a document a title for tabs, file properties and screen readers without printing it. A table whose bold names go down the side has its first column tagged as row headers. The starter templates state their language and score 100.
- The REST API has `POST /v1/report`, and both clients have `report()`: the quality report for programs that call the server.
- Every output is written to a temporary file in its folder and renamed into place, so a failed write, a time limit or a crash leaves the old file whole. A file that is locked by another program, write-protected, or a folder is IO004 with a plain message; missing output folders are made.
- Documents, included files and bibliographies saved as UTF-16 or Windows-1252 are read as what they are (IO005 says when that was a guess), and fixes are written back in the same encoding. A PDF, Word file or picture given as input is refused by name instead of being typeset as noise.
- An unexpected exception is a diagnostic (INT001) in the API, the command line and the MCP server, never a stack trace; `TEXWRIGHT_DEBUG=1` prints the trace.
- MCP: a cancelled request stops its worker, many requests at once take turns, a client that closes its end still gets its answers, an argument by another name (`content` for `source`) is pointed out, and formula errors in a document passed as `source` have exact columns.
- `texwright explain REF001` (MCP: `get_guide` with `code`) says what a code means, its usual cause, and shows an example before and after the repair.
- SRC001 finds text mangled on its way through JSON (`\\frac`, a form feed and "rac", `\n` written out), a document wrapped in a code fence, and Markdown in LaTeX. Other mistakes that used to pass in silence are reported: a table without its row of dashes, `##Heading`, `$ x $`, a `%` that eats the rest of a formula, an unclosed code fence, front matter below the top, a stray `\item`, a `tabular` without columns, a missing `;` in TikZ, margins wider than the page, a damaged picture in `check`.
- JSON documents: syntax errors and schema errors have a line and column, plain words, and a fix where one edit settles it.
- `--version` starts about 20% faster, and long documents render about 20% faster (2,000 paragraphs, 1 MB of Markdown).
- `SOURCE_DATE_EPOCH` also fixes `\today`, `date: today` and `\currenttime`, which printed the current day.

- Keep the PDF verification dependency compatible with Node 20; all PDF readback tests still run on both supported CI runtimes.
- Resolve the existing ancestors of new output paths before checking workspace containment. MCP document creation now works under directory aliases such as macOS temporary folders, while symlink escapes and dangling links remain blocked.
- Use canonical paths in repair summaries so directory aliases do not turn local filenames into long relative paths.
- Text copied or extracted from a PDF keeps its spaces. Words were placed one by one with nothing between them, so copy-paste, search, pdf-parse and invoice scanners read "Carrier:LoneStar". Each interword space, and each wide gap between table cells on a line, now carries the font's blank space glyph mapped to U+0020, stretched over the gap. Every word stays exactly where it was: the rendered pages of the docs, examples, LaTeX stress files and an Ethereal invoice are pixel-identical to before. No spaces appear between CJK characters, inside formulas or before a line-end hyphen.

## 0.3.4

Faster, steadier output, and a one-call repair loop.

- `texwright watch doc.md -o doc.pdf` renders again on every save in one warm process. It watches every file the last render read (included files, images, the bibliography, fonts, plot data) and redoes only the layout an edit touched: a text edit goes from save to PDF in about 100 ms, byte-identical to a fresh render. `--debounce` sets the quiet time in milliseconds.
- `texwright repair doc.md` (MCP `repair_document`) checks, applies safe fixes until none is left (taking back a round that makes things worse), renders when the document is clean, and answers in a few lines: what it fixed, what is left with its fix, and where things landed. `--budget` caps the answer's length in characters.
- Layout checks that a reader would notice: MD002 (a `$` that never closes), LAY004 (a float more than two pages after its first reference), LAY005 (a widow or orphan line, info), LAY006 (a table, image or display wider than the column), A11Y001 (an image with no alt text or caption) and A11Y002 (text contrast below 4.5:1).
- Microtypography as pdfTeX does it: characters hang into the margin (protrusion) and glyphs widen or narrow by up to 2% (expansion) before the spaces stretch. Across the benchmark, the spread of interword spaces halves (1.82 pt to 0.93 pt) and lines ending in a hyphen fall from 98 to 18. `microtype: false` in front matter (or `\usepackage[expansion=false]{microtype}`) turns it off, and the output is then byte-identical to 0.3.3.
- A long line in a code block wraps at spaces and after `/ . , ; : = & ?` instead of running into the margin. A display formula that is at most a quarter too wide is scaled down to fit.
- Startup: `--version` runs in about 100 ms instead of 195, `check` in about 165 instead of 290. The bundle is one classic script loaded lazily, with a V8 code cache kept per version in the user's cache folder.
- The MCP server's memory levels off around 220 MB instead of growing; `TEXWRIGHT_WORKER_MB` sets the worker limit.
- `texwright --version --json` hashes the code that actually runs (`dist/texwright-core.js`).

## 0.3.3

- A Markdown table whose header row and delimiter row disagree in length (`| A | B | C |` over `|---|---|`) is TBL001 instead of turning silently into a paragraph of pipes.
- `scripts/release-check.mjs` installs the exact tarball that will ship into an empty folder and checks every advertised diagnostic and feature through the installed CLI; a release ships only when it passes.
- A math error points at the offending command, not at the `$`, `$$`, `\(` or `\begin{equation}` around it: columns were one or two early inline, and an error inside a trimmed environment body landed on the line before.

## 0.3.2

Found while rebuilding the paper with every figure drawn by texwright (Mermaid, TikZ, pgfplots 3D, forest, circuitikz, PSTricks, algorithms).

- algpseudocode's `\Call{Name}{args}` and `\textproc` work inside `$...$`, as models write them in `\State` lines.
- A fix that changes letter case on top of another edit (`\Call` to `\cal`) is no longer marked safe, so `check --fix` cannot apply it unseen.
- `texwright preview --page` takes ranges: `--page 1-4,7`.
- pgfplots 3D: tick labels of two axes that meet at a front corner no longer print on top of each other ("00").
- Placement lists an algorithm as an algorithm, not as a figure.
- A table row with more cells than the table has columns is warning TBL001, in Markdown and LaTeX, instead of losing the extra cells quietly.
- A table too wide for the page is laid out as a browser lays out an automatic table: each column first gets its longest word, then the rest of the width is shared; a cell may break after / or + when it must. Text that still runs into the next column is LAY001.
- LTX004 no longer claims that TikZ, pgfplots and PSTricks are unsupported.
- The guide says that a render with errors still writes a PDF and exits 1, so success is judged by the exit code.
- A code block meant as a diagram but shown as code is warning DIAG002: a misspelt fence language (```meraid, ```tkiz) gets a safe fix, and an unlabelled block that is plainly Mermaid says so. Before, the diagram silently became source text.
- A misspelt LaTeX environment (`\begin{alignn}`) is an error with a safe fix at both `\begin` and `\end`, instead of a warning that kept the body.
- Column types a document declares (`\newcolumntype{Y}`, dcolumn's `D{.}{.}{2.3}`) count as columns.
- Brand fonts: `mainfont`, `sansfont` and `monofont` (and fontspec's `\setmainfont`, `\setsansfont`, `\setmonofont` with `Path=`, `BoldFont=`, `ItalicFont=`) set the PDF's and the HTML's faces from installed fonts or from font files next to the document, found by family name or file name, with bold and italic found beside them. New warning FONT002 when a face cannot be used.
- The paper is rebuilt: its pipeline and repair-loop figures are Mermaid, page resolution is TikZ with an algorithm beside it, the document tree is forest, line-breaking demerits are a pgfplots surface, and a new section covers the diagram and drawing interpreters with a circuit, a PSTricks plot and the 56-document drawing benchmark.

## 0.3.1

Fixes from a bug sweep (every test document rendered to PDF and HTML, mutation fuzzing) and from review.

- Inline math matches the body text: digits, upright letters, `+`, `=` and punctuation in math are set in Latin Modern, the body's face, as TeX takes them from cmr, instead of the heavier KaTeX faces.
- Quotes and dashes in footnotes curl like the body's.
- `\,` and `\thinspace` are a narrow no-break space, so `-18\,°C` never breaks across lines; in Markdown, `\,` after a digit is a thin space too.
- `\cref` and `\Cref` follow cleveref: "eq. (1)", "eqs. (1) and (2)", "Equations (1) to (3)", "fig. 1 and eq. (4)".
- `\multirow` text is centred across its rows; an `\hline` between groups of rows is drawn; LaTeX table headers are no longer bolded (the source decides), and rows above an `\hline` count as a header only when there are one or two.
- `\url{linkedin.com/in/x}` and `\href{www.example.org}{...}` link with https:// and a bare e-mail address with mailto:, instead of being dropped from the PDF.
- The outline counts references to code listings (it showed 0).
- OPT001 is a warning everywhere (the default is used), as the guide says.
- An image-name fix is marked safe when it is unambiguous and keeps the digits (`plto.png` for `plot.png`, `plot.png` for the only `plot.svg`), so `check --fix` applies it; `fig1` for `fig2` stays unsafe.
- The command line reports which page each heading, figure, table, numbered equation and theorem landed on, after "wrote" and as `placement` in `--diagnostics json`.
- A figure or diagram taller than the page is shrunk to fit with room for its caption.
- A TikZ or PSTricks picture that grows past 1 MB of drawing (a loop run to its cap) stops with a warning instead of taking seconds to draw.

## 0.3.0

Every drawing package models reach for is now drawn by texwright's own interpreters, each measured on a corpus of documents written the way models write them (`test/tikz-suite-3d`, `tikz-suite-trees`, `tikz-suite-circuits`, `pstricks-suite`; 56 documents, all clean).

- pgfplots 3D: `\addplot3` surfaces (surf, mesh, patch, `shader` flat, faceted or interp), 3D lines and parametric curves, scatter, quiver and contour plots, in a projected box like pgfplots' own (default view 25/30, back panes, grid, front tick edges) with depth-sorted patches. Colour maps (hot, jet, viridis, cool, plasma and more, or `colormap={name}{...}`), `colorbar` and `point meta`. Samples are capped at 100 x 100 per surface.
- pgfplots `fill between` with `soft clip`, between named plots or a `\path[name path=...]`; 2D axes with a colour bar or quiver plot drawn as pgfplots draws them.
- tikz-3dplot: `\tdplotsetmaincoords`, `tdplot_main_coords`, rotated coordinates, `\tdplotsetcoord` and `\tdplotdrawarc`.
- TikZ trees (`child`, `grow`, level styles, edge labels, fork edges) and mind maps; the forest package with a packed layout that never overlaps (`for tree`, `where`, `tier`, `roof`, `forked edges`, `folder`); the graphs library (`\graph` with layered, tree, spring and circular layouts).
- circuitikz with its sizes and conventions: `to[R=$R_1$, v=..., i>^=..., *-o]` bipoles (resistors, capacitors, inductors, diodes, sources, batteries, switches, meters, lamps, fuses), op amps, BJTs and MOSFETs with their anchors, transformers, grounds and supplies, logic ports and flip-flops, in American or European style. An unknown component is a labelled box with TIKZ001.
- PSTricks: `pspicture` with the pstricks objects, fill styles, shadows and arrows; pst-plot (`\psaxes`, `\psplot` with PostScript or algebraic functions, data plots), pst-node, pst-tree, and basic pst-eucl, pst-3dplot and pst-coil. New warning PST001.
- siunitx and mhchem commands (`\si`, `\SI`, `\num`, `\ce`) work in TikZ node text.
- `\tikzstyle{name}=[...]` in the document body no longer leaks its text, and inline `\tikz \draw ...;` works in Markdown.
- TikZ: `x={(..)}`, `y=` and `z=` vectors are no longer scaled twice by an earlier `scale`.

## 0.2.0

- Diagrams from Mermaid's syntax, drawn by texwright itself with no browser, in a few milliseconds each: flowcharts (layered layout with subgraphs, every node shape and link kind), sequence, class, state and ER diagrams, gantt, pie, xy and quadrant charts, timelines, mindmaps and user journeys. A ```` ```mermaid ```` block becomes a figure that can be captioned, labelled and referenced. Labels are set in Computer Modern Sans and measured with the real font; Mermaid themes and `themeVariables` apply, and `diagram-theme` sets them for the whole document. Mistakes are error DIAG001 with the document line, a hint and often a fix.
- TikZ and pgfplots drawn by texwright's own interpreter, in the common subset: paths, nodes and shapes, styles, `\foreach`, `positioning`, `calc`, `automata`, `angles`, `fit`, decorations and shading, and `axis` with `\addplot` from coordinates, expressions and tables, bars, legends and log axes. Node text uses the document's math. A `tikzpicture` in a `figure` takes its caption; ```` ```tikz ```` blocks work in Markdown. Features drawn approximately or skipped are warning TIKZ001.
- Wider LaTeX, measured on a stress corpus of 30 documents in the forms models write them (`test/latex-stress/`): `report`, `book`, `memoir`, moderncv, IEEEtran, revtex, amsart, elsarticle, llncs, KOMA-Script and authblk title pages, algorithm2e, cancel, mathtools' `cases*` and `\prescript`, braket, threeparttable, `\makecell`, glossaries and acronym, todonotes, mdframed, lipsum, xparse, `\ifthenelse` and many smaller commands; beamer and chemfig approximated with info LTX007. `\multirow` cells keep their column in PDF tables, `\noindent` is honoured, and centred text stays centred across `\\`.
- Faster to start: the package is one bundled file loaded with Node's compile cache, so a command starts in about 200 ms, and the MCP server keeps a warm worker so repeated tool calls take 15 to 20 ms.
- Fixed: an IEEEtran `	hanks` after `\` in the title put its mark on a line of its own.

## 0.1.0

First release.

- Markdown (CommonMark plus GitHub tables and pandoc extensions), a LaTeX article subset, and a JSON document tree as input; LaTeX and Markdown can be mixed in one file.
- PDF from texwright's own typesetting engine (no TeX, no browser, no runtime dependencies): Knuth–Plass line breaking, a TeX-style page builder with footnotes at the foot of the page and floating figures, subset fonts, links, bookmarks and reproducible output with `SOURCE_DATE_EPOCH`. Standalone HTML, and the numbered document tree as JSON.
- Math typeset by TeX's rules (Appendix G of *The TeXbook*) in PDF and as MathML in HTML, with LaTeX numbering: per-row numbers in `align` and `gather`, `\nonumber`, `\tag`, `multline`, `alignat`, `eqnarray`, `\newcommand` and `\DeclareMathOperator`.
- SVG figures drawn as vectors by texwright's own SVG renderer; PNG and JPEG embedded.
- Text in Latin Modern with ligatures and kerning, subset OpenType (CFF) embedding, and hyphenation with TeX's US English patterns.
- Layout from the document: `papersize`, `geometry`, `margin`, `fontsize`, `theme`, `landscape`, `page-numbers`, `header` and `footer` in front matter, or `\documentclass` and geometry options in LaTeX. Authors may carry affiliations (pandoc/Quarto-style author objects).
- Numbered sections (with appendix letters), figures and subfigures, tables, listings and theorems with shared counters and `\newtheorem[section]` numbering; `@fig:x`, `\ref`, `\eqref`, `\pageref`, `\autoref`, `\cref`.
- Citations from BibTeX or CSL-JSON in numeric or author-year style.
- A table of contents and `\pageref` with exact page numbers from repeated layout passes.
- Structured diagnostics with stable codes, positions, excerpts and fix hints; `--diagnostics json` and `--diagnostics compact`; `texwright check` for validation in milliseconds.
- Machine-applicable fixes on diagnostics (`{line, col, old, new, safe}`) for undefined labels, unknown citation keys, misspelt math commands and near-miss image names; `texwright check --fix` applies the safe ones.
- `texwright outline`: headings, figures, tables, equations, theorems, listings and citations with lines, labels and reference counts.
- An MCP server with `render_document`, `check_document`, `fix_document`, `outline_document`, `get_schema`, `get_guide` and `new_document`.
- Templates (`texwright new paper|report|homework|notes|cv|letter|memo|proposal`), a one-page cheat sheet (`texwright guide --short`), and `max-pages`, which tightens margins and then the body size until a PDF fits.
- Written for what language models actually produce, measured on a benchmark of documents models wrote for a PDF (`npm run bench`):
  - siunitx, mhchem and physics commands, `\bm`, `\mathbbm` and `\nicefrac` without loading anything; conventional shorthands such as `\R` and `\argmax` read the usual way with an info note
  - `thebibliography`, `algorithm` and `algorithmic`, the `letter` and `exam` classes, `\qedhere`, `tikzcd` (approximate), `\includesvg`, counters, `\iffalse` and `\newif`, `\rule`, `\hrulefill`, size switches, `center` and `flushright`, `\DeclarePairedDelimiter`, `\texorpdfstring`, `\ref` inside formulas
  - pandoc habits: `header-includes` macros, `numbersections`, a closing `# References` heading
  - fixes for likely typos in front-matter keys (OPT002) and LaTeX command names (LTX001); a math command in running text is typeset as math (LTX006)
- Page previews: `texwright preview` and the MCP tool `preview_page` draw the PDF's pages as PNG with texwright's own rasterizer (glyph outlines from the fonts, vector figures, images), and a PDF render reports the page each heading, figure, table and equation landed on.
- More of what models write: tcolorbox boxes, `\DeclareSIUnit`, `\DeclarePairedDelimiterX`, `\hfill`, `\parindent`, colours, size switches, run-in `\paragraph` headings, siunitx `S` table columns, exam bonus questions, fontawesome icons (left out quietly), pandoc's `^sup^` and `~sub~`, money amounts beside `$` math, and bold-label lines in Markdown.
- Fixed: the slash of `\neq` and other overlays was drawn beside the symbol in PDF; tables with an X column beside a natural-width column ran into the margin.
- SVG figures drawn as a browser draws them: linear and radial gradients (every spread method, stop opacity) as PDF shadings, opacity on the paint or as a transparency group, masks as soft masks, `mix-blend-mode`, pattern fills tile by tile, stroked and gradient-filled text, text on a path, text decorations, HTML labels in `foreignObject` (Mermaid's, draw.io's), clip paths made of text, `image-rendering: pixelated`, and CSS attribute selectors, structural pseudo-classes, sibling combinators and `:not()`. Filters (blur, drop shadow, offset, flood, composite, merge, blend, colour matrix, component transfer, morphology, and the CSS filter functions) run on pixels from texwright's own rasterizer; a shadow becomes an image under the element, which stays vector. Named fonts such as Georgia or Arial Black use the installed font when there is one. Checked against Chrome on a suite of 30 figures (`scripts/svg-compare.mjs`, also through poppler for the PDF).
- Page previews draw gradients, opacity, groups, soft masks and blend modes, and can be transparent.
- Safe by default: sanitized raw HTML, nothing fetched from the network, images, `\input` files and bibliographies only from the document's folder (symlinks resolved, network paths refused before any file access).
- Hardened against hostile documents: linear-time parsers with caps on macro, math, YAML alias, footnote and BibTeX expansion; a fuzzing and performance test suite; per-request time limits and a workspace root for the MCP server.
- Three themes: article, modern, compact.
