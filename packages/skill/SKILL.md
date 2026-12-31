---
name: texwright
description: Make finished PDF, Word (.docx), PowerPoint (.pptx) and web page files from text with texwright. Use when someone wants a report, paper, letter, memo, proposal, résumé or CV, invoice, menu, certificate, flyer, newsletter, event program, handout or slide deck as a file, wants a chart or PDF made from a CSV file, or wants a Markdown, LaTeX or Word file converted, restyled or fixed. Turns Markdown or notes into Word or PDF in one step, with nothing else installed. Handles equations, citations, charts, diagrams, columns, colors and a company's branding, and checks and repairs its own layout. Not for editing spreadsheets, photos or existing PDFs.
license: MIT
compatibility: Needs Node.js 20 or newer, and either the texwright MCP tools or the texwright command.
---

# Documents with texwright

Write the document as text, let texwright check it, fix what it reports, render it, then look at the pages. The same source becomes PDF, HTML, Word and PowerPoint.

If tools named `check_document`, `render_document` and `repair_document` are available, use them. Otherwise use the command `texwright`. Both do the same work.

The tools take `path` for the source file, `output_path` for the finished one and `pages: [1, 2]` for previews: `repair_document {"path": "report.md", "output_path": "report.docx"}`. The ending of `output_path` picks the format: .pdf, .docx, .pptx, .html, .md or .json.

## The loop

1. Start from a template when one fits: `new_document` or `texwright new report -o report.md`. Kinds: paper, report, homework, notes, cv, invoice, menu, certificate, letter, memo, proposal, slides, pitch, brand.
2. Write the content. The syntax you need most is below; `get_guide` or `texwright guide --short` has the rest.
3. Repair and render in one call: `repair_document` or `texwright repair report.md -o report.docx`. Safe fixes are applied to the file. What is left comes with a line number and a hint.
4. Fix what is left in the source. Never hide a problem by deleting the content it points at.
5. Judge the pages: `quality_report` or `texwright report report.md`. It draws them and answers pass or fail with a score, and gives each problem its page and place: overflow, overlaps, blank pages, small text, missing descriptions. `repaired` findings need nothing.
6. Look at the result yourself: `preview_page` or `texwright preview report.md --page 1,2`. Check what the report cannot, such as whether a figure shows the right thing.

If the same diagnostic comes back twice, read its explanation (`texwright explain CODE`) instead of trying the same change again.

## Writing

- Settings go in front matter: `title`, `author`, `date`, `lang` (en), `theme` (article, modern, compact, elegant), `papersize`, `toc`, `brand`, `bibliography`, `max-pages`.
- The look is front matter too: `colors: {primary: "#7a2318", background: "#fbf7ec"}`, `title-align`, `heading-align: center`, `heading-rule: true`, `frame: double`, `geometry: margin=0.9in`, `mainfont`.
- Side by side: `::: columns` around `::: {.column width=60%}` blocks. `Role \hfill 2021 to 2024` pushes to the right margin; `Soup \dotfill 9` fills the line with dots; `\hrulefill` draws a line to sign on.
- Size, color and room: `[Priya Raman]{size=40pt color=primary}` (a color from `colors:`, a name or a hex value), `::: center`, `\vspace{1cm}`, and `\vfill` to push what follows to the foot of the page.
- Math: `$a^2$` in a line, `$$ ... $$ {#eq:name}` on its own.
- Labels and references: `# Results {#sec:results}`, then `@sec:results`. Figures use `#fig:`, tables `#tbl:`, equations `#eq:`.
- Citations: `[@key]` with a `.bib` file in `bibliography`.
- Table captions: a line `Table: Sales by region. {#tbl:sales}` under the table. `{width=100%}` there makes it as wide as the text, `{.right width=45%}` stands it at the right, and empty header cells leave the header out.
- Charts: a ```` ```chart ```` block with `type: column`, `x: [Q1, Q2]` and `series: {North: [120, 132]}`. Word and PowerPoint get a chart that can be edited. From a file: `data: sales.csv`, `x: month`, `y: revenue`, `series: region`, and `aggregate: mean` where rows should not be added up.
- Pictures: `![What it shows](file.png)`. The words are read aloud to people who cannot see it.
- Callouts: `> [!note]`, `> [!tip]`, `> [!warning]`.
- Use only facts, numbers and sources you have. A made-up citation passes every check here.

## Slides

Add `slides: true` to the front matter or ask for `.pptx`. A `#` heading starts a section, a `##` heading starts a slide. One idea on a slide, with a title that states it. Speaker notes go in `::: notes`. Set `colors: {primary: "#5a3214", accent: "#d98e32", background: "#fdf9f3"}` to suit the subject, and `footer:` for a line on every slide.

Use shapes instead of bullets where the content has one. Each is a container around a list whose items begin with the headline in bold; they become shapes that can be edited in PowerPoint:

```markdown
::: stats
- **$310,000** revenue last year
- **62%** gross margin
:::
```

- `::: stats`: 2 to 4 figures that matter, drawn large.
- `::: cards`: 2 to 6 points with a sentence each, such as risks, features or a team.
- `::: steps`: a numbered list for a plan, a timeline or a process.
- A ```` ```chart ```` with a short list beside it: numbers that are compared or that make up a whole.
- `## The ask {.dark}` sets a slide light on the main color. Good for the last one.

Bullets are for what is none of these. Vary the slides: two of the same kind in a row are enough. When a slide is reported as overfull, split it or cut words; making the text smaller stops at the brand's minimum size on purpose.

## A company's look

If they have a PowerPoint or Word template, turn it into a brand once: `import_brand` or `texwright brand template.pptx -o brands/acme.yaml`. Then write `brand: acme` in the front matter. Every format uses it.

## Changing a Word file

Turn it into Markdown (`texwright report.docx -t md`), edit the text, and write it back into the original: `texwright report.md -o new.docx --template report.docx` (MCP `template` on `render_document`). Styles, page setup, headers and footers stay. DOCX002 lists what the Markdown could not hold, such as comments; tell the person.

## Before handing it over

Say which files you made, how many pages or slides, and any warning that is left. If something could not be fixed, say that too.
