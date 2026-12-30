/**
 * What each diagnostic code means, for `texwright explain <CODE>` and the MCP `explain` tool: the
 * meaning in plain words, the usual cause, and an example before and after the repair.
 *
 * The catalogue with severities is CODES in diagnostics.ts; this table is apart from it so that a
 * render does not carry the text. The examples are real: test/explain.test.ts runs every one marked
 * md, tex or json and expects the code from `before` and not from `after`.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { CODES, type Code, type Severity } from "./diagnostics.js";
import { closestFix } from "./fixes.js";

export interface Explanation {
  /** What the code says about the document, in plain words. */
  means: string;
  /** What usually causes it, and what to do. */
  cause: string;
  /** Language of the example: a document (md, tex, json), a command line (sh), or another file named in its first line. */
  lang?: "md" | "tex" | "json" | "sh" | "bib" | "svg" | "yaml";
  before?: string;
  after?: string;
}

export const EXPLANATIONS: Record<Code, Explanation> = {
  IO001: {
    means: "The document, a bibliography or a stylesheet named on the command line or in front matter could not be read. The message says why: no such file, a folder, a locked file, or a file that is not text.",
    cause: "A misspelt name, or a path relative to the wrong folder: the document's path counts from the current folder, and paths inside it from the folder the document is in.",
    lang: "sh",
    before: "texwright report.markdown -o report.pdf",
    after: "texwright docs/report.md -o report.pdf",
  },
  IO002: {
    means: "A file the document includes (\\input, \\include, \\lstinputlisting) is missing, outside the allowed folder, or not text.",
    cause: "Paths count from the main document's folder. Files elsewhere are readable only with --allow-path.",
    lang: "tex",
    before: "\\documentclass{article}\\begin{document}\nBefore. \\input{chapters/intro}\n\\end{document}",
    after: "\\documentclass{article}\\begin{document}\nBefore. The text of the introduction.\n\\end{document}",
  },
  IO003: {
    means: "A file includes itself, directly or through other files. The second inclusion is skipped.",
    cause: "An \\input copied into the file it names. Remove the one the message points to.",
  },
  IO004: {
    means: "The output file could not be written. A file that was there before is unchanged.",
    cause: "It is open in a program that locks it (Word, Adobe Reader), it is write-protected, or the disk is full. Close it there, or write to another name.",
    lang: "sh",
    before: "texwright report.md -o report.pdf     (report.pdf is open in Adobe Reader)",
    after: "texwright report.md -o report-2.pdf",
  },
  IO005: {
    means: "The file is not UTF-8. Its accented letters were read as Windows-1252 (Latin-1), which is right for most old Western European files and wrong for others.",
    cause: "An old LaTeX source, or an editor set to an ANSI code page. Check the accents in the output, or save the file as UTF-8.",
  },
  IO006: {
    means: "There is nothing to typeset: the file has no text, or only settings, comments and definitions.",
    cause: "The file was not saved, the wrong file was named, or the text ended up inside a comment.",
    lang: "md",
    before: "<!-- # Results\n\nThe text. -->",
    after: "# Results\n\nThe text.",
  },
  OPT001: {
    means: "An option or a front-matter value cannot be used, so the default was used instead.",
    cause: "A value outside the allowed list, or a length without its unit. The hint names what is accepted.",
    lang: "md",
    before: "---\nmargin: wide\n---\n\nText.",
    after: "---\nmargin: 2.5cm\n---\n\nText.",
  },
  OPT002: {
    means: "A front-matter key is not one texwright knows, but is close to one it does. The key has no effect.",
    cause: "A typing mistake in the key.",
    lang: "md",
    before: "---\nbibilography: refs.bib\n---\n\nText.",
    after: "---\nkeywords: [paper]\n---\n\nText.",
  },
  PREV001: {
    means: "A page preview could not draw something exactly as a PDF viewer would. The PDF itself is unaffected.",
    cause: "A rare drawing feature or font in the page. Judge that spot in a PDF viewer.",
  },
  SRC001: {
    means: "The text is not what its author wrote: backslashes were lost or doubled on the way, line breaks arrived as \\n, the whole document sits in a code block, or a LaTeX file has Markdown in it. It would be shown as plain text.",
    cause: "Text that went through JSON or a program string with too much or too little escaping, or a chat reply saved with its ``` lines. Write the document to a file and give its path.",
    lang: "md",
    before: "The ratio $\\\\frac{a}{b}$ is small.",
    after: "The ratio $\\frac{a}{b}$ is small.",
  },
  YAML001: {
    means: "The block between the --- lines at the top is not valid YAML, so none of its settings were used.",
    cause: "Most often a value with a colon followed by a space, which YAML reads as another key. Put such a value in quotes.",
    lang: "md",
    before: "---\ntitle: Attention: a review\n---\n\nText.",
    after: '---\ntitle: "Attention: a review"\n---\n\nText.',
  },
  MD001: {
    means: "A Markdown construct was opened and not finished, or cannot be read the way it seems to be meant.",
    cause: "A missing closing line: --- after front matter, or ::: after a theorem or other fenced div.",
    lang: "md",
    before: "---\ntitle: Notes\n\n# First\n\nText.",
    after: "---\ntitle: Notes\n---\n\n# First\n\nText.",
  },
  MD002: {
    means: "A $ looks like the start of a formula but there is no closing $, so the text is shown as it stands.",
    cause: "A forgotten $, a space just inside a $ (then it does not count as math), or a price: write \\$ for a dollar sign.",
    lang: "md",
    before: "The energy is $E = mc^2 in these units.",
    after: "The energy is $E = mc^2$ in these units.",
  },
  JSON001: {
    means: "The JSON document tree is not valid JSON, or does not follow the schema. The message starts with the path of the wrong part, such as blocks[2].content[0].",
    cause: "A block or inline type that does not exist, a missing field, or a trailing comma. `texwright schema` prints the format.",
    lang: "json",
    before: '{"texwright": 1, "meta": {}, "blocks": [{"t": "Paragraph", "content": []}]}',
    after: '{"texwright": 1, "meta": {}, "blocks": [{"t": "Para", "content": [{"t": "Text", "text": "Hello."}]}]}',
  },
  LTX001: {
    means: "texwright does not know this LaTeX command. The command was dropped and its arguments were kept as text.",
    cause: "A misspelt command, one from a package texwright does not cover, or one you meant to define. Define it with \\newcommand, or replace it with plain LaTeX.",
    lang: "tex",
    before: "\\documentclass{article}\\begin{document}\nRun \\shellcmd{make}.\n\\end{document}",
    after: "\\documentclass{article}\n\\newcommand{\\shellcmd}[1]{\\texttt{#1}}\n\\begin{document}\nRun \\shellcmd{make}.\n\\end{document}",
  },
  LTX002: {
    means: "texwright does not know this LaTeX environment. Its content was kept as ordinary text.",
    cause: "A misspelt name (then it is an error, with a fix) or an environment from a package texwright does not cover. Define it with \\newenvironment or use a standard one.",
    lang: "tex",
    before: "\\documentclass{article}\\begin{document}\n\\begin{itemise}\n\\item One\n\\end{itemise}\n\\end{document}",
    after: "\\documentclass{article}\\begin{document}\n\\begin{itemize}\n\\item One\n\\end{itemize}\n\\end{document}",
  },
  LTX003: {
    means: "A brace, bracket, math delimiter or environment is opened and not closed, closed and not opened, or closed by the wrong name.",
    cause: "A missing } or \\end. The position is where the unclosed one begins, which can be far above where the output goes wrong.",
    lang: "tex",
    before: "\\documentclass{article}\\begin{document}\nThis is \\textbf{important.\n\\end{document}",
    after: "\\documentclass{article}\\begin{document}\nThis is \\textbf{important}.\n\\end{document}",
  },
  LTX004: {
    means: "The document uses something only a real TeX engine can run. That part was left out.",
    cause: "Packages that execute TeX or outside programs. Export that figure as SVG or PDF from TeX and include it as an image.",
  },
  LTX005: {
    means: "A LaTeX command is known, but its arguments are missing or malformed.",
    cause: "An empty or missing {...} after the command.",
    lang: "tex",
    before: "\\documentclass{article}\\begin{document}\nAs shown \\cite{}.\n\\end{document}",
    after: "\\documentclass{article}\\begin{document}\nAs shown.\n\\end{document}",
  },
  LTX006: {
    means: "A command that works only in math was used in running text. It was typeset as math, which is almost always what is meant; real LaTeX would stop here.",
    cause: "Missing $...$ around a symbol.",
    lang: "tex",
    before: "\\documentclass{article}\\begin{document}\nThe angle \\alpha is small.\n\\end{document}",
    after: "\\documentclass{article}\\begin{document}\nThe angle $\\alpha$ is small.\n\\end{document}",
  },
  LTX007: {
    means: "A construct is supported in a simplified form. The content is all there; its look differs from LaTeX's.",
    cause: "Nothing is wrong with the document. Look at that spot in the output and decide whether it will do.",
  },
  MATH001: {
    means: "A formula has a mistake and cannot be typeset; its source is shown in its place. The message says what is wrong and the position points at it.",
    cause: "An unknown command, a missing } or \\right, or & outside an aligned environment.",
    lang: "md",
    before: "The ratio $\\frac{a}{b$ is small.",
    after: "The ratio $\\frac{a}{b}$ is small.",
  },
  MATH002: {
    means: "A macro is defined twice, or replaces a built-in command. The last definition is used from there on.",
    cause: "Two \\newcommand lines for one name. Use \\renewcommand when it is on purpose, or pick another name.",
    lang: "md",
    before: "$$\\newcommand{\\R}{A} \\newcommand{\\R}{B} \\R$$",
    after: "$$\\newcommand{\\R}{A} \\renewcommand{\\R}{B} \\R$$",
  },
  MATH003: {
    means: "A shorthand such as \\R or \\E is not defined in the document. It was read the way most papers use it.",
    cause: "A missing macro definition. Define it to be certain of its meaning.",
    lang: "md",
    before: "For $x \\in \\R$.",
    after: "For $x \\in \\mathbb{R}$.",
  },
  MATH004: {
    means: "A commutative diagram was drawn as a grid with straight arrows.",
    cause: "Bent or crossing arrows in tikz-cd. If they matter, render the diagram to SVG and include it as a figure.",
  },
  REF001: {
    means: "A reference names a label that no heading, figure, table, equation or theorem has. It is shown as ??. As a warning: a link such as [the method](#method) leads to nothing in the document.",
    cause: "A misspelt label (then there is a fix), or a label that was never added: {#sec:name} after a heading, {#fig:name} after an image, \\label{eq:name} in an equation.",
    lang: "md",
    before: "# Method {#sec:method}\n\nSee @sec:methods.",
    after: "# Method {#sec:method}\n\nSee @sec:method.",
  },
  REF002: {
    means: "Two things have the same label, so a reference to it is ambiguous. It points to the first.",
    cause: "A copied figure or equation that kept its label.",
    lang: "md",
    before: "# One {#sec:a}\n\nText.\n\n# Two {#sec:a}\n\nText.",
    after: "# One {#sec:a}\n\nText.\n\n# Two {#sec:b}\n\nText.",
  },
  REF003: {
    means: "A label's prefix says one kind of thing (fig:) and it is attached to another (a section). The reference works, but probably points to the wrong place.",
    cause: "In LaTeX, \\label before \\caption: it then takes the number of the section. Put \\label after \\caption.",
    lang: "md",
    before: "# Results {#fig:results}\n\nSee @fig:results.",
    after: "# Results {#sec:results}\n\nSee @sec:results.",
  },
  REF004: {
    means: "A page reference has a number only in PDF, because HTML has no pages.",
    cause: "\\pageref in a document written as HTML. Refer to the section or figure instead.",
  },
  CITE001: {
    means: "A citation key is in none of the bibliography files. It is shown as a question mark.",
    cause: "A misspelt key (then there is a fix), or an entry missing from the .bib file.",
    lang: "tex",
    before: "\\documentclass{article}\\begin{document}\nSee \\cite{knuth1984}.\n\\begin{thebibliography}{9}\n\\bibitem{knuth84} D. E. Knuth. The TeXbook. 1984.\n\\end{thebibliography}\n\\end{document}",
    after: "\\documentclass{article}\\begin{document}\nSee \\cite{knuth84}.\n\\begin{thebibliography}{9}\n\\bibitem{knuth84} D. E. Knuth. The TeXbook. 1984.\n\\end{thebibliography}\n\\end{document}",
  },
  CITE002: {
    means: "The document cites sources but names no bibliography.",
    cause: "A missing `bibliography: refs.bib` in front matter, or \\bibliography{refs} in LaTeX. An @name that is no citation can be written \\@name.",
    lang: "md",
    before: "As shown by [@knuth84].",
    after: "As shown by Knuth.",
  },
  CITE003: {
    means: "Part of a bibliography file could not be read. Entries before and after it still work.",
    cause: "In BibTeX, an unclosed brace, a missing comma between fields, or an entry without a key.",
    lang: "bib",
    before: "@book{knuth84,\n  title = {The TeXbook}\n  author = {Donald E. Knuth},\n  year = 1984,\n}",
    after: "@book{knuth84,\n  title = {The TeXbook},\n  author = {Donald E. Knuth},\n  year = 1984,\n}",
  },
  CITE004: {
    means: "An entry lacks a field the citation style prints, so the reference is incomplete.",
    cause: "No author, title or year in the entry. Add it; use {n.d.} for a year nobody knows.",
    lang: "bib",
    before: "@book{knuth84,\n  title = {The TeXbook},\n  author = {Donald E. Knuth},\n}",
    after: "@book{knuth84,\n  title = {The TeXbook},\n  author = {Donald E. Knuth},\n  year = 1984,\n}",
  },
  IMG001: {
    means: "An image is missing, outside the allowed folder, damaged, or not of a type texwright can show. A framed placeholder stands in its place.",
    cause: "Image paths count from the document's folder. Check the name and its ending.",
    lang: "md",
    before: "![Growth by year](figures/growth.png)",
    after: "Growth by year is described in the text.",
  },
  IMG002: {
    means: "An image is on the web and texwright does not use the network.",
    cause: "Download the image next to the document and name the local file. For HTML, --allow-net keeps the link.",
    lang: "md",
    before: "![Logo](https://example.com/logo.png)",
    after: "The logo is on the web site.",
  },
  IMG003: {
    means: "The image exists, but its format cannot be put into this kind of output.",
    cause: "A PDF or EPS figure, or a web address in a PDF. Export the figure as SVG (sharp at any size) or PNG.",
  },
  SVG001: {
    means: "Something in an SVG figure was drawn approximately or left out.",
    cause: "Filters, scripts, animation or embedded HTML in the SVG. Export it again as plain SVG, or as PNG.",
  },
  CHART001: {
    means: "Part of a chart block could not be read, so it is missing from the chart, or there is no chart at all.",
    cause: "A value that is not a number, a misspelt key, or more values than there are names on the axis. The position is the line inside the block.",
    lang: "md",
    before: "```chart\ntype: column\nx: [Q1, Q2]\nseries: {Sales: [140, lots]}\n```",
    after: "```chart\ntype: column\nx: [Q1, Q2]\nseries: {Sales: [140, 160]}\n```",
  },
  CHART002: {
    means: "A setting in a chart block was not one texwright knows, and was read the way it was probably meant. The chart is drawn.",
    cause: "Another tool's name for a kind of chart or a key, or a misspelling. Apply the fix if there is one, or check the chart.",
  },
  DIAG001: {
    means: "A Mermaid diagram has a mistake and could not be drawn; its source is shown. The position is the line inside the diagram.",
    cause: "A missing bracket in a node, or a kind of diagram texwright does not draw. Put labels with ( ) or [ ] in them in quotes.",
    lang: "md",
    before: "```mermaid\nflowchart LR\n  A[Start --> B\n```",
    after: "```mermaid\nflowchart LR\n  A[Start] --> B\n```",
  },
  DIAG002: {
    means: "A code block looks like a diagram, but its language is missing or misspelt, so it is shown as code.",
    cause: "Write ```mermaid on the opening line.",
    lang: "md",
    before: "```mermiad\nflowchart LR\n  A --> B\n```",
    after: "```mermaid\nflowchart LR\n  A --> B\n```",
  },
  TIKZ001: {
    means: "A TikZ or pgfplots feature was drawn approximately or left out; the rest of the picture is there.",
    cause: "An option or library texwright does not cover. Look at the picture; if something is missing, simplify it or include it as SVG.",
  },
  PST001: {
    means: "A PSTricks feature was drawn approximately or left out; the rest of the picture is there.",
    cause: "An option or macro texwright does not cover. Look at the picture; if something is missing, include it as SVG.",
  },
  FONT001: {
    means: "No font on hand has this character, so a box or nothing is shown for it.",
    cause: "An emoji or a rare script. Use another character, or name a font that has it (mainfont in front matter).",
  },
  FONT002: {
    means: "A font the document asks for was not found or cannot be embedded. The theme's font is used.",
    cause: "The font is not installed on this machine, or the file is not next to the document.",
    lang: "md",
    before: "---\nmainfont: No Such Font\n---\n\nText.",
    after: "---\ntheme: modern\n---\n\nText.",
  },
  LAY001: {
    means: "A line, cell or box is wider or taller than the space it has, and sticks out.",
    cause: "A long unbreakable word, address, formula or piece of code. Break it, or give it more room (a wider column, smaller margins).",
  },
  LAY002: {
    means: "The text was set a little tighter to fit the page limit.",
    cause: "max-pages is set. Nothing to do if the result reads well.",
  },
  LAY003: {
    means: "The document is longer than its max-pages, even at the tightest setting that is still readable.",
    cause: "Shorten the text, or raise max-pages.",
  },
  LAY004: {
    means: "A figure or table ended up more than two pages after the text that first mentions it.",
    cause: "Many large figures close together. Move it nearer its first mention, or make it smaller.",
  },
  LAY005: {
    means: "One line of a paragraph stands alone at the top or bottom of a page.",
    cause: "Chance. Changing a few words in the paragraph, or fit-pages, usually settles it.",
  },
  LAY006: {
    means: "A table, image or displayed formula is wider than the text.",
    cause: "Too many columns or a very long line. Drop or shorten columns, break the formula with aligned, or turn the page (landscape).",
  },
  LAY007: {
    means: "Something did not fit the page as written, and the layout was changed to make it fit. No text was changed.",
    cause: "A wide table, a long address, a heading at the foot of a page, or one line alone on the last page. Nothing to do if the result reads well; layout-repair: false turns it off.",
  },
  LAY008: {
    means: "Two things on a page cover each other, such as a table that runs into the text beside it.",
    cause: "A size or position given by hand, or a picture larger than its place. Make one smaller, or move it.",
  },
  VIS001: {
    means: "Something is drawn in the margin of the page, seen by looking at the drawn page.",
    cause: "A wide drawing, a long word, or something moved by hand. Give it a width, or break it. The quality report gives the place.",
  },
  VIS002: {
    means: "A page inside the document is blank or nearly empty.",
    cause: "Two page breaks in a row, or a page break just before something that starts a new page by itself. Remove one.",
  },
  VIS003: {
    means: "Text is drawn over other text or over a picture, so neither can be read there.",
    cause: "Labels too close together in a drawing, or a position given by hand. Move one of them.",
  },
  VIS004: {
    means: "A character has no shape in any font here, so the page shows an empty box or a gap.",
    cause: "A rare symbol or a script the fonts do not have. Use another character, or set mainfont to a font that has it.",
  },
  VIS005: {
    means: "Text came out so small or so pale on the page that it cannot be read.",
    cause: "A large picture shrunk to fit, whose labels shrank with it, or light gray text. Make the picture wider or its labels larger.",
  },
  TBL001: {
    means: "A table row has more cells than the table has columns. The extra cells are left out of the output, so text is missing. As a note: a row has fewer, and its last cells are empty.",
    cause: "A | inside a cell (write \\| for it), or a separator row with too few columns.",
    lang: "md",
    before: "| Name | Value |\n| --- | --- |\n| pipe | a | b |",
    after: "| Name | Value |\n| --- | --- |\n| pipe | a \\| b |",
  },
  A11Y001: {
    means: "An image has no description, so a reader who cannot see it learns nothing from it.",
    cause: "Empty brackets. Say in them what the picture shows.",
    lang: "md",
    before: "Our logo ![](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==) here.",
    after: "Our logo ![Blue square](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==) here.",
  },
  A11Y002: {
    means: "Text is too close in color to its background to read comfortably (contrast below 4.5 to 1).",
    cause: "Light gray or yellow text on white. Use a darker shade.",
  },
  A11Y003: {
    means: "The headings skip a level, from a first level heading to a third, say. Screen readers move by level and would seem to miss a section.",
    cause: "A heading level chosen for its size. Use the next level down, and let the theme set the size.",
  },
  A11Y004: {
    means: "The document has no title, or does not say what language it is in. A screen reader reads the title first and picks its voice by the language.",
    cause: "Front matter without title: or lang:. Add both, for example lang: en.",
  },
  A11Y005: {
    means: "A table has no header row, so a screen reader cannot say which column a cell belongs to.",
    cause: "A tabular without a \\midrule under its first row, or an empty first row. Name the columns.",
  },
  A11Y006: {
    means: "A link's text does not say where it goes. Read on its own, as screen readers list links, it tells nothing.",
    cause: "Words such as \"here\" or \"this link\". Make the link of the words that name the page.",
  },
  A11Y007: {
    means: "A heading has no text, so it is an empty entry in the contents and in a screen reader's list of headings.",
    cause: "A # left behind, or a heading that holds only a picture without a description. Remove it, or give it text.",
  },
  A11Y008: {
    means: "Something is told apart by color alone, which is lost in black and white print and on readers who do not see the difference.",
    cause: "Text such as \"the red rows\". Say it in words too, or add a mark or a pattern.",
  },
  A11Y009: {
    means: "Text on the page is too small to read comfortably.",
    cause: "A wide table or picture made to fit by shrinking it. Drop columns, turn the page, or make the picture wider.",
  },
  HTML001: {
    means: "Raw HTML in the document held something unsafe or unsupported, which was removed.",
    cause: "Scripts, event handlers, frames or styles. Say it in Markdown where you can.",
    lang: "md",
    before: "Text.\n\n<div>More.<script>go()</script></div>",
    after: "Text.\n\n<div>More.</div>",
  },
  PDF001: {
    means: "The pages were made but could not be written as PDF.",
    cause: "A mistake in texwright, rarely in the document. Please report it with the document; HTML output may still work.",
  },
  PDF002: {
    means: "Page numbers in references kept changing between passes, so one of them may be off by one page.",
    cause: "A page reference right at a page break. Rewording nearby text settles it.",
  },
  PDF003: {
    means: "A link or bookmark could not be put into the PDF. The text is there without it.",
    cause: "An address that is not valid, or a link to a place that does not exist.",
  },
  BRAND001: {
    means: "The brand file (colors, fonts, logo) could not be read, so the default look is used.",
    cause: "A misspelt path, or a file that is not valid. Paths count from the document's folder.",
  },
  BRAND002: {
    means: "One value in the brand file cannot be used. The default is kept for it; the rest of the brand applies.",
    cause: "A color that is not #RRGGBB, an unknown font, or a logo file that is missing.",
  },
  SLD001: {
    means: "Content on a slide does not fit its box or runs off the slide.",
    cause: "Too much text or too large a picture for one slide. Shorten it, or split the slide.",
  },
  SLD002: {
    means: "Two boxes on a slide cover each other.",
    cause: "Positions or sizes given by hand. Move or shrink one, or let the layout place them.",
  },
  SLD003: {
    means: "Text on a slide is smaller than the smallest size the brand allows for reading from a distance.",
    cause: "Too much on the slide, or a size given by hand. Split the slide.",
  },
  SLD004: {
    means: "A slide's content did not fit and goes on on the next slide.",
    cause: "More text than one slide holds. Fine as it is, or split it where you choose.",
  },
  SLD005: {
    means: "Text on a slide was made a little smaller to fit; it is still readable.",
    cause: "Slightly too much text. Shorten it to get the normal size back.",
  },
  SLD006: {
    means: "A slide fits, but holds more than an audience takes in.",
    cause: "Too many lines or words. Keep the main point and say the rest, or split the slide.",
  },
  DOCX001: {
    means: "The Word file could not be read, so there is no document.",
    cause: "It is damaged, protected by a password, larger than 256 MB, in the old .doc format, or no Word file at all. The message says which. Open it in Word and save it as .docx without a password.",
    lang: "sh",
    before: "texwright report.doc -t md --from docx",
    after: "texwright report.docx -t md",
  },
  DOCX002: {
    means: "Something in the Word file has no place in a texwright document (a comment, a text box, SmartArt, a macro, a picture in a format of Windows only) and was left out or simplified. There is one report for each kind, with how many there were and where the first one stands.",
    cause: "Word can do it and the document tree can't. Nothing is wrong with the file. What must stay has to be put into the text in Word, or added after the conversion.",
  },
  DOCX003: {
    means: "The Word file did not say what something is, so it was read the likely way: tracked changes as accepted, bold lines as headings, text in a typewriter face as code.",
    cause: "Formatting by hand where Word has a style. Look at the places named; in Word, the styles Heading 1, Quote, Caption and so on say it for certain.",
  },
  OFF001: {
    means: "The Word or PowerPoint file could not be made.",
    cause: "A mistake in texwright, rarely in the document. Please report it with the document; PDF output may still work.",
  },
  OFF002: {
    means: "Word or PowerPoint has no equivalent for something in the document; the nearest one is used.",
    cause: "Nothing is wrong with the document. Open the file and check that spot.",
  },
  TIME001: {
    means: "The document took longer than the time limit, or the request was cancelled. Nothing was written.",
    cause: "A macro that calls itself, a huge table, or a very long document. Raise the limit with --timeout, or split the document.",
    lang: "sh",
    before: "texwright book.md -o book.pdf --timeout 5",
    after: "texwright book.md -o book.pdf --timeout 120",
  },
  MEM001: {
    means: "The document needed more memory than there is. Nothing was written.",
    cause: "A very large document, table or picture. Split it into parts.",
  },
  PATH001: {
    means: "The MCP server reads and writes only inside its workspace folder, and this path is outside it.",
    cause: "An absolute path, or one with .. in it. Use a path inside the workspace, or start the server with --root for another folder.",
  },
  INT001: {
    means: "Something went wrong inside texwright. It is not a mistake in the document.",
    cause: "A bug. Taking out the last thing you added usually gets past it. Please report it with the document; TEXWRIGHT_DEBUG=1 prints the details to include.",
  },
};

export interface Explained extends Explanation {
  code: Code;
  severity: Severity;
  summary: string;
}

/** The entry for a code as a person types it ("ref001"); undefined, with the nearest code, when there is none. */
export function explain(code: string): { found: Explained } | { found?: undefined; near?: string } {
  const key = code.trim().toUpperCase();
  if (Object.hasOwn(EXPLANATIONS, key)) {
    const c = key as Code;
    return { found: { code: c, ...CODES[c], ...EXPLANATIONS[c] } };
  }
  return { near: closestFix(key, Object.keys(CODES), 2)?.replacement };
}

/** An entry as text for a terminal or an agent. */
export function formatExplanation(e: Explained): string {
  const block = (label: string, s: string) => `${label}\n${s.split("\n").map((l) => `    ${l}`.trimEnd()).join("\n")}`;
  const parts = [`${e.code} (${e.severity}): ${e.summary}`, e.means, `Usual cause: ${e.cause}`];
  if (e.before) parts.push(block("Before:", e.before));
  if (e.after) parts.push(block("After:", e.after));
  return parts.join("\n\n");
}
