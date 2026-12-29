---
name: texwright
description: Make finished documents from Markdown, LaTeX or JSON with texwright. PDF reports and papers, Word files (.docx), PowerPoint decks (.pptx), web pages, with equations, citations, charts, diagrams and a company's branding, and repair the problems it reports. Use when someone wants a document, report, paper, letter, memo, CV or slide deck as a file, or wants a Markdown or LaTeX file converted or fixed. Not for editing an existing spreadsheet or image.
license: MIT
compatibility: Needs Node.js 20 or newer, and either the texwright MCP tools or the texwright command.
---

# Documents with texwright

Write the document as text, let texwright check it, fix what it reports, render it, then look at the pages. The same source becomes PDF, HTML, Word and PowerPoint.

If tools named `check_document`, `render_document` and `repair_document` are available, use them. Otherwise use the command `texwright`. Both do the same work.

## The loop

1. Start from a template when one fits: `new_document` or `texwright new report -o report.md`.
2. Write the content. The syntax you need most is below; `get_guide` or `texwright guide --short` has the rest.
3. Repair and render in one call: `repair_document` or `texwright repair report.md -o report.docx`. Safe fixes are applied to the file. What is left comes with a line number and a hint.
4. Fix what is left in the source. Never hide a problem by deleting the content it points at.
5. Look at the result: `preview_page` or `texwright preview report.md --page 1,2`. Check that nothing is cut off, that tables are readable and that figures are where the text expects them.

If the same diagnostic comes back twice, read its explanation (`texwright explain CODE`) instead of trying the same change again.

## Writing

- Settings go in front matter: `title`, `author`, `date`, `theme` (article, modern, compact), `papersize`, `toc`, `brand`, `bibliography`.
- Math: `$a^2$` in a line, `$$ ... $$ {#eq:name}` on its own.
- Labels and references: `# Results {#sec:results}`, then `@sec:results`. Figures use `#fig:`, tables `#tbl:`, equations `#eq:`.
- Citations: `[@key]` with a `.bib` file in `bibliography`.
- Table captions: a line `Table: Sales by region. {#tbl:sales}` under the table.
- Callouts: `> [!note]`, `> [!tip]`, `> [!warning]`.
- Use only facts, numbers and sources you have. A made-up citation passes every check here.

## Slides

Add `slides: true` to the front matter or ask for `.pptx`. A `#` heading starts a section, a `##` heading starts a slide. One idea on a slide, with a title that states it. Speaker notes go in `::: notes`. When a slide is reported as overfull, split it or cut words; making the text smaller stops at the brand's minimum size on purpose.

## A company's look

If they have a PowerPoint or Word template, turn it into a brand once: `import_brand` or `texwright brand template.pptx -o brands/acme.yaml`. Then write `brand: acme` in the front matter. Every format uses it.

## Before handing it over

Say which files you made, how many pages or slides, and any warning that is left. If something could not be fixed, say that too.
