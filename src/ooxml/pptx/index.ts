/**
 * PowerPoint output: a laid-out deck as a .pptx with native, editable content (ECMA-376,
 * transitional PresentationML and DrawingML).
 *
 * The scene says where everything goes; this writer says it in PowerPoint's own terms: a theme,
 * a master and twelve layouts from the brand, slides whose text fills the layouts' placeholders,
 * real tables, charts, equations, notes and sections.
 *
 *   package.ts   parts, content types, relationships
 *   colors.ts    brand colours as theme colours
 *   theme.ts     the theme and the table style
 *   plan.ts      what goes to the master and the layouts
 *   style.ts     paragraph styles by level
 *   text.ts      text bodies
 *   equation.ts  formulas
 *   media.ts     pictures and charts, each stored once
 *   shapes.ts    a slide's boxes
 *   layouts.ts   master and layouts
 *   notes.ts     speaker notes
 *
 * The same document gives the same bytes: nothing is dated unless SOURCE_DATE_EPOCH is set, and
 * identifiers come from the content.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { SLIDE_LAYOUTS, type DeckScene, type SlideBox, type SlideScene } from "../../slides/types.js";
import type { WriteContext } from "../../write/html.js";
import { el, xmlText } from "../xml.js";
import { type ColorMap, type DeckColors, deckColors, hex6 } from "./colors.js";
import { TREE_HEAD, backgroundXml, defaultParagraph, layoutXml, mapOverride, masterXml } from "./layouts.js";
import { Media } from "./media.js";
import { NOTES_SIZE, notesMasterXml, notesParagraphs, notesSlideXml } from "./notes.js";
import { Package, Rels } from "./package.js";
import { type DeckPlan, type LayoutPlan, type Placeholder, firstOf, isFixed, planDeck } from "./plan.js";
import { type ShapeEnv, ShapeIds, boxXml } from "./shapes.js";
import { levelXml, plainLevels } from "./style.js";
import { languageTag } from "./text.js";
import { type TableLook, guid, tableStylesXml, themeXml } from "./theme.js";
import { ROOT_NS, emu, extent } from "./units.js";

const PML = "application/vnd.openxmlformats-officedocument.presentationml";
const THEME = "application/vnd.openxmlformats-officedocument.theme+xml";
/** The first ids PowerPoint gives: slides count from 256, masters and layouts together from 2^31. */
const FIRST_SLIDE = 256;
const FIRST_MASTER = 2147483648;

export function writePptx(scene: DeckScene, ctx: WriteContext): Uint8Array {
  return new Deck(scene, ctx).write();
}

class Deck {
  private readonly pkg = new Package();
  private readonly media: Media;
  private readonly colors: DeckColors;
  private readonly plan: DeckPlan;
  private readonly lang: string;
  private readonly table: { xml: string; id: string };
  private readonly slides: { scene: SlideScene; part: string }[];
  private readonly partByNumber: Map<number, string>;

  constructor(
    private readonly scene: DeckScene,
    private readonly ctx: WriteContext,
  ) {
    this.media = new Media(this.pkg, ctx.diagnostics);
    this.colors = deckColors(scene.brand);
    this.plan = planDeck(scene, this.colors);
    this.lang = languageTag(scene.lang);
    this.table = tableStylesXml(scene.brand, this.colors, tableLook(scene));
    this.slides = scene.slides.map((s, i) => ({ scene: s, part: `ppt/slides/slide${i + 1}.xml` }));
    this.partByNumber = new Map(this.slides.map((s) => [s.scene.number, s.part]));
  }

  write(): Uint8Array {
    const { pkg, scene } = this;
    const root = new Rels("");
    const pres = new Rels("ppt/presentation.xml");
    const master = new Rels("ppt/slideMasters/slideMaster1.xml");

    const masterId = pres.id("slideMaster", master.source);
    const slideIds = this.slides.map((s) => pres.id("slide", s.part));
    const withNotes = scene.slides.map((s) => (s.notes?.length ? notesParagraphs(s.notes, this.ctx) : [])).map((p) => (p.some((x) => x.runs.length) ? p : undefined));
    const notesId = withNotes.some(Boolean) ? pres.id("notesMaster", NOTES_MASTER) : undefined;

    this.masterAndLayouts(master);
    this.slides.forEach((s, i) => this.slide(s.scene, s.part, withNotes[i], i + 1));
    if (notesId) {
      const rels = new Rels(NOTES_MASTER);
      const env = this.env(rels, this.colors.normal);
      rels.id("theme", "ppt/theme/theme2.xml");
      pkg.add(NOTES_MASTER, notesMasterXml(env, scene.width, scene.height), `${PML}.notesMaster+xml`, rels);
      pkg.add("ppt/theme/theme2.xml", themeXml(scene.brand, this.colors), THEME);
    }
    pkg.add("ppt/theme/theme1.xml", themeXml(scene.brand, this.colors), THEME);

    pres.id("presProps", "ppt/presProps.xml");
    pres.id("viewProps", "ppt/viewProps.xml");
    pres.id("theme", "ppt/theme/theme1.xml");
    pres.id("tableStyles", "ppt/tableStyles.xml");
    pkg.add("ppt/presentation.xml", this.presentation(masterId, notesId, slideIds), `${PML}.presentation.main+xml`, pres);
    pkg.add("ppt/presProps.xml", el("p:presentationPr", ROOT_NS), `${PML}.presProps+xml`);
    pkg.add("ppt/viewProps.xml", VIEW, `${PML}.viewProps+xml`);
    pkg.add("ppt/tableStyles.xml", this.table.xml, `${PML}.tableStyles+xml`);

    root.id("officeDocument", "ppt/presentation.xml");
    root.id("core-properties", "docProps/core.xml");
    root.id("extended-properties", "docProps/app.xml");
    pkg.add("docProps/core.xml", this.core(), "application/vnd.openxmlformats-package.core-properties+xml");
    pkg.add("docProps/app.xml", this.app(withNotes.filter(Boolean).length), "application/vnd.openxmlformats-officedocument.extended-properties+xml");
    return pkg.finish(root);
  }

  private env(rels: Rels, map: ColorMap): ShapeEnv {
    return {
      colors: this.colors,
      map,
      brand: this.scene.brand,
      lang: this.lang,
      rels,
      slidePart: (n) => this.partByNumber.get(n),
      macros: this.scene.macros,
      diagnostics: this.ctx.diagnostics,
      media: this.media,
      ids: new ShapeIds(),
      tableStyle: this.table.id,
    };
  }

  private masterAndLayouts(rels: Rels): void {
    const ids: string[] = [];
    SLIDE_LAYOUTS.forEach((name, i) => {
      const part = `ppt/slideLayouts/slideLayout${i + 1}.xml`;
      const layout = this.plan.layouts.get(name)!;
      const own = new Rels(part);
      const xml = layoutXml(layout, this.plan, this.env(own, layout.map));
      own.id("slideMaster", rels.source);
      this.pkg.add(part, xml, `${PML}.slideLayout+xml`, own);
      ids.push(rels.id("slideLayout", part));
    });
    const xml = masterXml(this.plan, this.env(rels, this.colors.normal), ids, FIRST_MASTER + 1);
    rels.id("theme", "ppt/theme/theme1.xml");
    this.pkg.add(rels.source, xml, `${PML}.slideMaster+xml`, rels);
  }

  private slide(s: SlideScene, part: string, notes: ReturnType<typeof notesParagraphs> | undefined, n: number): void {
    const layout = this.plan.layouts.get(s.layout) ?? this.plan.layouts.get("blank")!;
    const rels = new Rels(part);
    rels.id("slideLayout", `ppt/slideLayouts/slideLayout${SLIDE_LAYOUTS.indexOf(layout.name) + 1}.xml`);
    const env: ShapeEnv = { ...this.env(rels, layout.map), slideNumber: s.number };
    const bg = hex6(s.background, layout.background);
    if (bg !== hex6(this.scene.brand.colors.background)) env.ground = `#${bg.replace("#", "")}`;
    const taken = new Set<Placeholder>();
    const titled = s.boxes.some((b) => b.kind === "text" && placeholderFor(b, s, layout, new Set())?.type?.match(/itle$/) && b.paras.some((p) => p.runs.some((r) => r.text.trim())));
    // A slide with no words to be its title still says what it is: the slide has a name, and the shape
    // that matters most has it as its title, which screen readers and the Selection pane show.
    const spoken = s.title.trim() || mainText(s);
    const main = titled ? undefined : (s.boxes.find((b) => b.kind !== "shape" && b.role !== "logo" && b.role !== "footer" && b.role !== "slide-number" && b.role !== "decoration" && !isFixed(b, layout)) as SlideBox | undefined);
    let body = "";
    for (const b of s.boxes) {
      if (isFixed(b, layout)) continue;
      const ph = placeholderFor(b, s, layout, taken);
      if (ph) taken.add(ph);
      body += boxXml(b, b === main && spoken ? { ...env, slideTitle: spoken.slice(0, 200) } : env, ph);
    }
    const xml = el(
      "p:sld",
      ROOT_NS,
      el("p:cSld", { name: titled ? undefined : `Slide ${n}${spoken ? `: ${spoken.slice(0, 100)}` : ""}` }, bg === layout.background ? "" : backgroundXml(this.colors, env.map, bg), el("p:spTree", null, TREE_HEAD, body)),
      mapOverride(this.colors, layout.map),
    );
    if (notes) {
      const notesPart = `ppt/notesSlides/notesSlide${n}.xml`;
      const own = new Rels(notesPart);
      own.id("notesMaster", NOTES_MASTER);
      own.id("slide", part);
      this.pkg.add(notesPart, notesSlideXml(notes, s.number, this.env(own, this.colors.normal)), `${PML}.notesSlide+xml`, own);
      rels.id("notesSlide", notesPart);
    }
    this.pkg.add(part, xml, `${PML}.slide+xml`, rels);
  }

  private presentation(masterId: string, notesId: string | undefined, slideIds: string[]): string {
    const { scene, colors } = this;
    const c = { colors, map: colors.normal };
    const levels = plainLevels(colors.scheme[colors.normal.tx1]);
    const four3 = Math.abs(scene.width / scene.height - 4 / 3) < 0.01;
    return el(
      "p:presentation",
      { ...ROOT_NS, saveSubsetFonts: true, autoCompressPictures: false },
      el("p:sldMasterIdLst", null, el("p:sldMasterId", { id: FIRST_MASTER, "r:id": masterId })),
      notesId && el("p:notesMasterIdLst", null, el("p:notesMasterId", { "r:id": notesId })),
      slideIds.length > 0 && el("p:sldIdLst", null, ...slideIds.map((rid, i) => el("p:sldId", { id: FIRST_SLIDE + i, "r:id": rid }))),
      el("p:sldSz", { cx: slideSide(scene.width), cy: slideSide(scene.height), type: four3 && emu(scene.width) === 9144000 ? "screen4x3" : undefined }),
      el("p:notesSz", NOTES_SIZE),
      el("p:defaultTextStyle", null, defaultParagraph(this.lang), ...levels.map((s, i) => levelXml(i, s, c, scene.brand))),
      this.sections(),
    );
  }

  /** The deck's sections, which PowerPoint shows as groups in the slide sorter: one from each section slide on. */
  private sections(): string {
    const { slides } = this.scene;
    if (!slides.some((s) => s.layout === "section" && !(s.continued && s.continued > 1))) return "";
    const groups: { name: string; ids: number[] }[] = [];
    slides.forEach((s, i) => {
      const starts = s.layout === "section" && !(s.continued && s.continued > 1);
      if (starts || !groups.length) groups.push({ name: (starts ? s.title.trim() || mainText(s) : this.scene.title?.trim()) || (starts ? `Section ${groups.length + 1}` : "Default Section"), ids: [] });
      groups[groups.length - 1]!.ids.push(FIRST_SLIDE + i);
    });
    const p14 = "http://schemas.microsoft.com/office/powerpoint/2010/main";
    const list = groups.map((g, i) => el("p14:section", { name: g.name.slice(0, 200), id: guid(`section ${i} ${g.name}`) }, el("p14:sldIdLst", null, ...g.ids.map((id) => el("p14:sldId", { id })))));
    return el("p:extLst", null, el("p:ext", { uri: "{521415D9-36F7-43E2-AB2F-B90AF26B5E84}" }, el("p14:sectionLst", { "xmlns:p14": p14 }, ...list)));
  }

  private core(): string {
    const { scene, ctx } = this;
    const text = (tag: string, v: string | undefined): string => (v?.trim() ? `<${tag}>${xmlText(v.trim())}</${tag}>` : "");
    const epoch = Number(process.env.SOURCE_DATE_EPOCH);
    // sx: without SOURCE_DATE_EPOCH the file carries no date, so that the same document always gives the same file.
    const at = Number.isFinite(epoch) && epoch > 0 && epoch < 253402300800 ? new Date(epoch * 1000).toISOString().replace(/\.\d+Z$/, "Z") : undefined;
    const date = (tag: string): string => (at ? el(tag, { "xsi:type": "dcterms:W3CDTF" }, at) : "");
    return el(
      "cp:coreProperties",
      {
        "xmlns:cp": "http://schemas.openxmlformats.org/package/2006/metadata/core-properties",
        "xmlns:dc": "http://purl.org/dc/elements/1.1/",
        "xmlns:dcterms": "http://purl.org/dc/terms/",
        "xmlns:dcmitype": "http://purl.org/dc/dcmitype/",
        "xmlns:xsi": "http://www.w3.org/2001/XMLSchema-instance",
      },
      text("dc:title", scene.title),
      text("dc:creator", scene.author),
      text("cp:keywords", ctx.doc.meta.keywords?.join(", ")),
      text("dc:language", this.lang),
      text("cp:lastModifiedBy", scene.author),
      "<cp:revision>1</cp:revision>",
      date("dcterms:created"),
      date("dcterms:modified"),
    );
  }

  private app(notes: number): string {
    const { scene } = this;
    const wide = Math.abs(scene.width / scene.height - 16 / 9) < 0.01;
    return el(
      "Properties",
      { xmlns: "http://schemas.openxmlformats.org/officeDocument/2006/extended-properties", "xmlns:vt": "http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes" },
      "<TotalTime>0</TotalTime><Application>texwright</Application>",
      `<PresentationFormat>${wide ? "Widescreen" : Math.abs(scene.width / scene.height - 4 / 3) < 0.01 ? "On-screen Show (4:3)" : "Custom"}</PresentationFormat>`,
      `<Slides>${scene.slides.length}</Slides><Notes>${notes}</Notes><HiddenSlides>0</HiddenSlides>`,
    );
  }
}

const NOTES_MASTER = "ppt/notesMasters/notesMaster1.xml";

const VIEW = el(
  "p:viewPr",
  ROOT_NS,
  '<p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="80000"/></p:normalViewPr>',
  '<p:slideViewPr><p:cSldViewPr snapToGrid="0"><p:cViewPr varScale="1"><p:scale><a:sx n="100" d="100"/><a:sy n="100" d="100"/></p:scale><p:origin x="0" y="0"/></p:cViewPr><p:guideLst/></p:cSldViewPr></p:slideViewPr>',
  '<p:notesTextViewPr><p:cViewPr><p:scale><a:sx n="1" d="1"/><a:sy n="1" d="1"/></p:scale><p:origin x="0" y="0"/></p:cViewPr></p:notesTextViewPr>',
  '<p:gridSpacing cx="76200" cy="76200"/>',
);

/** A slide's side, inside the 1 to 56 inches PowerPoint allows. */
function slideSide(pt: number): number {
  return Math.min(51206400, Math.max(914400, extent(pt)));
}

/** The words that say most about a slide without a title: its first text, or the description of its picture. */
function mainText(s: SlideScene): string {
  for (const b of s.boxes) {
    if (b.role === "footer" || b.role === "slide-number" || b.role === "logo" || b.role === "decoration") continue;
    if (b.kind === "text") {
      const t = b.paras.map((p) => p.runs.map((r) => (r.lineBreak ? " " : r.text)).join("")).join(" ").replace(/\s+/g, " ").trim();
      if (t) return t;
    }
    if (b.kind === "image" && b.alt.trim()) return b.alt.trim();
  }
  return "";
}

/** The layout's placeholder a box fills: the first box of its role does, when the placeholder takes that kind of content. */
function placeholderFor(b: SlideBox, s: SlideScene, layout: LayoutPlan, taken: ReadonlySet<Placeholder>): Placeholder | undefined {
  if (b.kind === "shape" || firstOf(s, b.role) !== b) return undefined;
  const p = layout.placeholders.find((x) => x.role === b.role && !taken.has(x));
  if (!p) return undefined;
  if (b.kind === "text") return p.type === "pic" || p.type === "tbl" ? undefined : p;
  if (b.kind === "image") return p.type === undefined || (p.type === "pic" && !b.chart) ? p : undefined;
  if (b.kind === "table") return p.type === undefined || p.type === "tbl" ? p : undefined;
  return p.type === undefined ? p : undefined;
}

/** What tables in this deck look like, for the ones a person adds. */
function tableLook(scene: DeckScene): TableLook {
  const { colors } = scene.brand;
  for (const s of scene.slides) {
    for (const b of s.boxes) {
      const head = b.kind === "table" ? b.rows.find((r) => r.header)?.cells[0] : undefined;
      if (b.kind !== "table" || !head?.fill) continue;
      return { headFill: head.fill, headText: head.color ?? head.paras[0]?.runs[0]?.color ?? colors.onPrimary, rule: b.rule.color, ruleWidth: b.rule.width };
    }
  }
  return { headFill: colors.primary, headText: colors.onPrimary, rule: colors.rule, ruleWidth: 0.75 };
}

