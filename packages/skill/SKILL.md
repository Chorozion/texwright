---
name: texwright
description: Make finished documents from Markdown, LaTeX or JSON with texwright. PDF reports and papers, Word files (.docx), PowerPoint decks (.pptx), web pages, with equations, citations, charts, diagrams and a company's branding, and repair the problems it reports. Use when someone wants a document, report, paper, letter, memo, CV or slide deck as a file, or wants a Markdown or LaTeX file converted or fixed. Not for editing an existing spreadsheet or image.
license: MIT
compatibility: Needs Node.js 20 or newer, and either the texwright MCP tools or the texwright command.
---

# Documents with texwright

Write the document as text, let texwright check it, fix what it reports, render it, then look at the pages. The same source becomes PDF, HTML, Word and PowerPoint.

If tools named `check_document`, `render_document` and `repair_document` are available, use them. Otherwise use the command `texwright`. Both do the same work.

The tools take `path` for the source file, `to` for the format (`pdf`, `docx`, `pptx` or `html`), `output_path` for the finished file and `pages: [1, 2]` for previews: `repair_document {"path": "report.md", "to": "docx", "output_path": "report.docx"}`. Always give `to`: without it the tools write a PDF, whatever the file is called.

## The loop

1. Start from a template when one fits: `new_document` or `texwright new report -o report.md`.
2. Write the content. The syntax you need most is below; `get_guide` or `texwright guide --short` has the rest.
3. Repair and render in one call: `repair_document` or `texwright repair report.md -o report.docx`. Safe fixes are applied to the file. What is left comes with a line number and a hint.
4. Fix what is left in the source. Never hide a problem by deleting the content it points at.
5. Judge the pages: `quality_report` or `texwright report report.md`. It draws them and answers pass or fail with a score, and gives each problem its page and place: overflow, overlaps, blank pages, small text, missing descriptions. `repaired` findings need nothing.
6. Look at the result yourself: `preview_page` or `texwright preview report.md --page 1,2`. Check what the report cannot, such as whether a figure shows the right thing.

If the same diagnostic comes back twice, read its explanation (`texwright explain CODE`) instead of trying the same change again.

## Writing

- Settings go in front matter: `title`, `author`, `date`, `lang` (en), `theme` (article, modern, compact), `papersize`, `toc`, `brand`, `bibliography`.
- Math: `$a^2$` in a line, `$$ ... $$ {#eq:name}` on its own. The label goes after the closing `$$`, never inside.
- Labels and references: `# Results {#sec:results}`, then `@sec:results`. Figures use `#fig:`, tables `#tbl:`, equations `#eq:`.
- Citations: `[@key]` with a `.bib` file in `bibliography`.
- Table captions: a line `Table: Sales by region. {#tbl:sales}` under the table.
- Charts: a ```` ```chart ```` block with `type: column`, `x: [Q1, Q2]` and `series: {North: [120, 132]}`. Word and PowerPoint get a chart that can be edited.
- Pictures: `![What it shows](file.png)`. The words are read aloud to people who cannot see it.
- Callouts: `> [!note]`, `> [!tip]`, `> [!warning]`.
- Use only facts, numbers and sources you have. A made-up citation passes every check here.

## Slides

Add `slides: true` to the front matter or ask for `.pptx`. A `#` heading starts a section, a `##` heading starts a slide. One idea on a slide, with a title that states it. Speaker notes go in `::: notes`. When a slide is reported as overfull, split it or cut words; making the text smaller stops at the brand's minimum size on purpose.

## A company's look

If they have a PowerPoint or Word template, turn it into a brand once: `import_brand` or `texwright brand template.pptx -o brands/acme.yaml`. Then write `brand: acme` in the front matter. Every format uses it.

## Changing a Word file

Turn it into Markdown (`texwright report.docx -t md`), edit the text, and write it back into the original: `texwright report.md -o new.docx --template report.docx` (MCP `template` on `render_document`). Styles, page setup, headers and footers stay. DOCX002 lists what the Markdown could not hold, such as comments; tell the person.

## Before handing it over

Say which files you made, how many pages or slides, and any warning that is left. If something could not be fixed, say that too.
