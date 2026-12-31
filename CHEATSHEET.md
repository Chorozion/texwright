# texwright cheat sheet

Markdown or LaTeX in; PDF, HTML, Word (`-o doc.docx`) or PowerPoint (`-o deck.pptx`) out. Loop: write, `texwright check doc.md --diagnostics compact`, apply fixes (`--fix` does the safe ones), repeat until `ok`, then `texwright doc.md`. Start from a template: `texwright new paper|report|homework|notes|cv|invoice|menu|letter|memo|proposal|slides`.

```markdown
---
title: Title
author:
  - name: Your Name
    affiliation: Org
date: today
bibliography: refs.bib       # BibTeX or CSL-JSON
number-sections: true
toc: true
papersize: a4                # letter (default), a4, a5, legal, b5
geometry: margin=2cm
fontsize: 11pt
theme: article               # article, modern, compact, elegant (menus, invitations)
colors: {primary: "#1f3a5f"} # also text, accent, background, link
heading-rule: true           # also title-align, heading-align: center, frame: double
max-pages: 2                 # tighten the layout to fit
macros:
  R: \mathbb{R}
---

# Section {#sec:intro}

Inline $x^2$, display $$ E = mc^2 $$ {#eq:energy}, rows numbered in
\begin{align} a &= b \label{eq:a} \\ c &= d \nonumber \end{align}

Refs: @sec:intro, @eq:energy, \eqref{eq:a}, @fig:plot, @tbl:data, \pageref{sec:intro}.
Cite: [@key], [@a; @b, p. 4], @key says, \cite{key}.
Footnote.[^1]   [^1]: Text.

![Caption.](plot.svg){#fig:plot width=70%}

| a | b |
|---|--:|
| 1 | 2 |

Table: Caption. {#tbl:data}

::: {.theorem #thm:main title="Name"}
Statement.
:::
::: proof
Argument.
:::
::: note
Callout: note, tip, important, warning, caution.
:::
```

Labels: `sec:` `fig:` `tbl:` `eq:` `thm:` `lst:`. `{-}` after a heading leaves it unnumbered. Figures: SVG (vector) or PNG/JPEG next to the document; not PDF. Math: amsmath and amssymb, `\mathbb`, `\boldsymbol`, `\operatorname`, matrices, `cases`, `aligned`, plus siunitx (`\SI{9.8}{\meter\per\second\squared}`), mhchem (`\ce{H2O}`) and physics (`\dv{f}{x}`, `\abs{x}`, `\ket{0}`) without loading anything, and `\cancel`. TikZ, pgfplots (2D and 3D), forest, `\graph`, circuitikz and PSTricks pictures are drawn (TIKZ001 or PST001 for what is approximated), and ```` ```mermaid ```` blocks become figures (flowchart, sequence, class, state, ER, gantt, pie, xy, quadrant, timeline, mindmap, journey; errors are DIAG001). ```` ```chart ```` blocks draw data (`type: column`, `x: [Q1, Q2]`, `series: {2025: [140, 160]}`; also bar, line, area, pie, doughnut, scatter; errors are CHART001), or a CSV file (`data: sales.csv`, `x: month`, `y: revenue`, `series: region`, `aggregate: mean`). LaTeX can be mixed into Markdown; LaTeX files may use `thebibliography`, `algorithmic` or algorithm2e, the `report`, `book`, `letter`, `exam`, `moderncv`, IEEEtran, revtex, elsarticle and llncs classes, and boxes from tcolorbox, mdframed and todonotes; beamer frames become slides, and chemfig is approximated (info LTX007).

Layout: `::: columns` around `::: {.column width=60%}` blocks sets them side by side. `Role \hfill 2021` pushes to the right margin, `Soup \dotfill 9` fills with dots. Under a table, `Table: Caption {width=100%}` or `{.right width=45%}`; empty header cells make a table without a header. `[text]{size=28pt color=darkred}` sets size and color. `::: center`, `\vspace{1cm}` and `\vfill` place blocks on the page.

Slides: `slides: true` in front matter. `##` starts a slide, `#` makes a section slide, `---` starts one with no title, `::: notes` holds speaker notes, `::: columns` with `::: {.column width=50%}` splits a slide, `::: stats`, `::: cards` or `::: steps` around a list (`- **62%** gross margin`) draws figures, cards or numbered steps, `## Heading {.dark}` makes a slide in the main color, `footer:` a line on each, and `## Heading {layout=image-text}` picks a layout (otherwise chosen from the content). What doesn't fit is shrunk within limits, then continued; SLD001 to SLD003 name what is still wrong. Look: `brand: acme` reads `acme.yaml` (`texwright new brand`, or `texwright brand company.pptx`).

Diagnostics: `file:line:col E|W|I CODE message | hint | fix "old" -> "new" [safe]`. Apply a fix as an edit at that line. Common: REF001 undefined label, CITE001 unknown key, MATH001 bad formula, IMG001 missing image, LAY001 line too wide, LAY003 over max-pages, OPT001 bad option value. Long document: `texwright outline doc.md` lists sections, figures, tables and equations with line numbers. See the result: `texwright preview doc.md --page 1` writes a PNG of that page.
