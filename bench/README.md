# Benchmark: documents language models write

texwright is meant to take what a language model writes when someone asks it for a PDF, and turn it into the PDF on the first try. This folder measures that.

`corpus/` holds sets of 20 documents. Each was written by a model given only a one-line request ("Write me homework solutions for a linear algebra problem set, I'll turn it into a PDF") and told to write as it would for pandoc or a normal LaTeX installation, without running any converter. Every set mixes Markdown and LaTeX and covers papers, homework, lecture notes, reports, CVs, letters, exams, handouts, proposals and more, with the bibliographies and SVG figures the documents use. `manifest.json` in each set records the file, its kind, its format and the request.

Run it with

```
npm run bench
node bench/run.mjs --sets d --verbose
```

For each document the runner records whether it renders with no errors, whether it is clean (no errors and no warnings; info notes allowed), and whether the safe automatic fixes (`texwright check --fix`) make it clean. Documents are never modified: fixes are tried on copies under `bench/out/`.

## How the sets were used

- **A and C** were the development sets. Their failures drove the work: package commands models use without loading them (siunitx, mhchem, physics), `thebibliography`, `algorithmic`, `\qedhere`, the `letter` and `exam` classes, `\includesvg`, `tikzcd`, pandoc's habit of ending with an empty `# References` heading, and a PDF writer bug that drew the slash of `\neq` beside the equals sign.
- **B** was held out until A and C were clean, then run once. Its author's report had already named some of its packages, so it was not fully blind.
- **D** was written after that, by an agent told to report nothing about its contents, and run once at the end.

## Results

| Set | Role | Clean on the first try | Renders without errors |
|---|---|---|---|
| A + C | development, first run (package commands already in) | 29/40 (73%) | 37/40 (93%) |
| A + C | development, after the work | 40/40 | 40/40 |
| B | held out, first run | 15/20 (75%) | 19/20 (95%) |
| D | held out, first run | 12/20 (60%) | 16/20 (80%) |
| A to D | all 80, after fixing what B and D showed | 79/80 | 79/80 |

Markdown did better than LaTeX throughout. On first runs, 26 of 29 Markdown documents in A and C, all 14 in B and 9 of 10 in D were clean, against 3 of 11, 1 of 6 and 3 of 10 LaTeX documents: models writing LaTeX reach for whole document classes and packages (exam, letter, tcolorbox, physics, siunitx's own unit declarations). The one document still failing draws a figure with TikZ, which texwright does not render.

The held-out numbers are the ones to quote: 75% and 60% clean on the first try, 95% and 80% without errors. Every set's failures also led to fixes, so a fresh set written today would likely do better than D did, but only a new held-out set can show that.

Diagnostics do not catch everything that looks wrong, so every page of A, B and C was also looked at with `texwright preview`. That found problems no diagnostic reported: a siunitx `S` table column read as several columns, the `\neq` slash drawn beside the equals sign, `$` amounts of money read as math, `\paragraph` headings numbered and set apart, `\hfill` ignored, and a tabularx column running into the margin. All are fixed.

The corpus documents were written by Claude models. Results on other models' writing may differ; the runner works on any folder laid out the same way.

## The whole suite

`bench/run.mjs` asks one question, whether a document renders clean as PDF. `bench/suite.mjs` measures the rest in one run of about a minute:

```
npm run bench:suite
node bench/suite.mjs --json before.json
node bench/suite.mjs --compare before.json
```

- Every document as PDF, HTML and Word, and every sample deck in `examples/slides` as PowerPoint and as slides in PDF, with errors, warnings, size and time.
- Word and PowerPoint packages checked against the rules in `test/docx-validator.ts` and `test/pptx-validate.ts`: parts, relationships, content types, element order. That shows a file is well formed. It does not show how Office draws it.
- The quality report's score and codes for each.
- One mistake at a time put into each document (a letter missing in a reference, a doubled letter in a citation key, a misspelt command, a brace or a code fence left open, a misspelt image name): how many are reported, and how many the safe fixes repair.
- Median times for a cold start and for each kind of output.

With `--compare` it lists every document and mistake that got better or worse, and exits with 1 when something got worse. Times are listed and never fail a run, because a busy machine moves them more than most changes do.

The first run of the suite found that a code block left open before another one went unreported in 7 of 16 documents, with the text between them shown as code. That is reported now.

## Against other tools

```
node bench/rivals/mistakes.mjs --typst path/to/typst --pandoc path/to/pandoc --verbose
node bench/rivals/speed.mjs --typst path/to/typst --pandoc path/to/pandoc
```

Neither script downloads anything; a tool that is not there is left out.

`mistakes.mjs` puts one mistake at a time into the same one-page report, written in Markdown for texwright and pandoc and in Typst's markup for Typst. A tool scores when it prints something it does not print for the clean report. Results with texwright 0.6.0, Typst 0.15.1 and pandoc 3.7.0.2 on 2026-12-30 ("line": it named the line):

| Mistake | texwright | Typst | pandoc |
|:--|:--|:--|:--|
| Reference to a figure that does not exist | line | line | yes |
| Misspelt citation key | line | line | yes |
| Link to a section that does not exist | line | line | no |
| Same label used twice | line | line | line |
| Note mark without its note | line | n/a | no |
| Missing picture | line | line | no |
| Missing bibliography file | line | line | yes |
| Bibliography entry without its closing brace | line | line | line |
| Bibliography entry given twice | line | line | no |
| Misspelt command in a formula | line | line | yes |
| Brace left open in a formula | line | no | yes |
| `\left` without `\right` | line | n/a | no |
| Formula never closed | line | line | no |
| Code block never closed | line | line | no |
| Bold never closed | line | line | no |
| Table row with a cell too many | line | no | no |
| Table row with a cell missing | line | no | no |
| Table without its row of dashes | line | n/a | no |
| Heading without a space | line | no | no |
| Long identifier runs off the page | no, broken to fit | no | no |
| Table wider than the page | line, turned to fit | no | no |
| Formula wider than the page | line, broken to fit | no | no |
| Picture wider than the page | line, set smaller | no | no |
| Character no font has | line | no | no |
| Picture without a description | line | no | no |
| Heading level skipped | line | no | no |
| Text too pale to read | no, drawn in black | no | no |

Before we ran it, texwright named 21 of the 27. The link to a missing section, the unclosed bold, the short table row and the wide picture had passed in silence and are reported now, so this table shows a list we have since worked through. A brace left open in a Typst formula is legal Typst, and so is a row that spills into the next. pandoc writes HTML here, which has no page to run off, and does not number figures without a filter. texwright was asked for its quality report, Typst for a PDF with its usual settings. With `--pdf-standard ua-1` Typst also reports the character no font has, the picture without a description and the skipped heading level, which makes 15 of 24; the wide table, formula and picture still pass in silence.

`speed.mjs` times one fresh command each, in turns, with new text every round. The numbers in the main README come from it.
