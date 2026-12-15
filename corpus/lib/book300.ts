/**
 * The `book-300` generator: about 300 pages of LaTeX in twelve `\include`d chapters, with
 * sections, cross-references forward and backward, `\pageref`, footnotes, floats, equations,
 * an index, a BibTeX bibliography and hyperref (docs/12 §6).
 *
 * A pure function of its seed: the same seed gives the same bytes on every machine, so that
 * benchmarks on it are comparable (docs/12 §5). Only integer arithmetic and fixed tables are
 * used. The text is made by a small grammar over twelve themes; it reads as prose, if not as
 * very good prose, and it gives line and page breaking real work to do. Sources are filled at
 * 80 columns with two spaces of indentation per environment, as TeXforge's own hard wrap would
 * leave them (docs/09).
 */
import { Rng } from './rng.ts';

export interface Book300Options {
  seed: number;
  /** Scales the amount of text; 1 gives about 300 pages. */
  scale?: number;
}

// ---------------------------------------------------------------- vocabulary

interface Theme {
  title: string;
  /** [singular, plural] */
  nouns: Array<[string, string]>;
  adjectives: string[];
  people: string[];
  places: string[];
  /** Index terms with subentries: [term, subentries]. */
  terms: Array<[string, string[]]>;
}

const THEMES: Theme[] = [
  {
    title: 'Rivers and Estuaries',
    nouns: [['river', 'rivers'], ['estuary', 'estuaries'], ['channel', 'channels'], ['sandbank', 'sandbanks'], ['tide', 'tides'], ['weir', 'weirs'], ['meander', 'meanders'], ['floodplain', 'floodplains'], ['current', 'currents'], ['delta', 'deltas'], ['mudflat', 'mudflats'], ['tributary', 'tributaries'], ['ferry', 'ferries'], ['lock', 'locks'], ['towpath', 'towpaths'], ['silt', 'silts'], ['harbour', 'harbours'], ['gauge', 'gauges']],
    adjectives: ['tidal', 'brackish', 'navigable', 'silted', 'braided', 'shallow', 'swollen', 'sluggish'],
    people: ['Hydrographer Penrose', 'the engineer Telford', 'Captain Ashby', 'the surveyor Molyneux'],
    places: ['the Severn', 'the Humber', 'the Scheldt', 'the lower Rhine', 'the Gironde'],
    terms: [['tide', ['spring', 'neap', 'prediction of']], ['estuary', ['salinity of', 'mixing in']], ['silt', []], ['meander', ['migration of']], ['lock', []]],
  },
  {
    title: 'Clocks and the Measurement of Time',
    nouns: [['clock', 'clocks'], ['pendulum', 'pendulums'], ['escapement', 'escapements'], ['spring', 'springs'], ['dial', 'dials'], ['chronometer', 'chronometers'], ['gear', 'gears'], ['bob', 'bobs'], ['minute', 'minutes'], ['observatory', 'observatories'], ['sundial', 'sundials'], ['watch', 'watches'], ['balance', 'balances'], ['arbor', 'arbors'], ['bell', 'bells'], ['regulator', 'regulators']],
    adjectives: ['mechanical', 'accurate', 'temperature-compensated', 'portable', 'astronomical', 'weight-driven', 'slow', 'fast'],
    people: ['the clockmaker Harrison', 'Christiaan Huygens', 'the astronomer Maskelyne', 'the horologist Graham'],
    places: ['Greenwich', 'Leiden', 'the Royal Society', 'a workshop in Clerkenwell'],
    terms: [['escapement', ['anchor', 'deadbeat', 'grasshopper']], ['pendulum', ['compensated', 'seconds']], ['chronometer', ['marine']], ['longitude', ['by chronometer', 'by lunar distance']], ['regulator', []]],
  },
  {
    title: 'Maps and Surveying',
    nouns: [['map', 'maps'], ['survey', 'surveys'], ['baseline', 'baselines'], ['theodolite', 'theodolites'], ['triangle', 'triangles'], ['meridian', 'meridians'], ['contour', 'contours'], ['benchmark', 'benchmarks'], ['projection', 'projections'], ['scale', 'scales'], ['chain', 'chains'], ['parish', 'parishes'], ['boundary', 'boundaries'], ['sheet', 'sheets'], ['coastline', 'coastlines'], ['station', 'stations']],
    adjectives: ['trigonometrical', 'topographic', 'conformal', 'large-scale', 'hachured', 'measured', 'triangulated', 'provisional'],
    people: ['General Roy', 'the cartographer Mercator', 'Colonel Mudge', 'the geodesist Everest'],
    places: ['Hounslow Heath', 'the Great Arc', 'the Ordnance Survey', 'the Paris meridian'],
    terms: [['triangulation', ['primary', 'secondary']], ['projection', ['conformal', 'equal-area', 'Mercator']], ['baseline', ['measurement of']], ['contour', []], ['theodolite', []]],
  },
  {
    title: 'Bridges',
    nouns: [['bridge', 'bridges'], ['arch', 'arches'], ['span', 'spans'], ['pier', 'piers'], ['girder', 'girders'], ['cable', 'cables'], ['truss', 'trusses'], ['abutment', 'abutments'], ['deck', 'decks'], ['keystone', 'keystones'], ['caisson', 'caissons'], ['viaduct', 'viaducts'], ['load', 'loads'], ['rivet', 'rivets'], ['tower', 'towers'], ['foundation', 'foundations']],
    adjectives: ['cantilevered', 'suspended', 'masonry', 'wrought-iron', 'tubular', 'slender', 'continuous', 'prestressed'],
    people: ['the engineer Brunel', 'John Roebling', 'Benjamin Baker', 'the builder Perronet'],
    places: ['the Firth of Forth', 'the Menai Strait', 'the East River', 'the Seine at Neuilly'],
    terms: [['arch', ['masonry', 'thrust of']], ['suspension bridge', []], ['cantilever', []], ['caisson', ['disease']], ['truss', ['Warren', 'Pratt']]],
  },
  {
    title: 'Glass and Lenses',
    nouns: [['lens', 'lenses'], ['furnace', 'furnaces'], ['prism', 'prisms'], ['mirror', 'mirrors'], ['bubble', 'bubbles'], ['crucible', 'crucibles'], ['telescope', 'telescopes'], ['microscope', 'microscopes'], ['pane', 'panes'], ['bead', 'beads'], ['melt', 'melts'], ['focus', 'foci'], ['ray', 'rays'], ['spectacle', 'spectacles'], ['blank', 'blanks'], ['annealer', 'annealers']],
    adjectives: ['optical', 'achromatic', 'flint', 'crown', 'polished', 'molten', 'clear', 'refracting'],
    people: ['the optician Dollond', 'Joseph von Fraunhofer', 'Ernst Abbe', 'the glassmaker Guinand'],
    places: ['Murano', 'Jena', 'Benediktbeuern', 'a glasshouse in Stourbridge'],
    terms: [['lens', ['achromatic', 'aberration of']], ['glass', ['crown', 'flint', 'annealing of']], ['refraction', ['index of']], ['telescope', ['refracting', 'reflecting']], ['prism', []]],
  },
  {
    title: 'Paper and Printing',
    nouns: [['sheet', 'sheets'], ['press', 'presses'], ['forme', 'formes'], ['mould', 'moulds'], ['fibre', 'fibres'], ['watermark', 'watermarks'], ['quire', 'quires'], ['type', 'types'], ['compositor', 'compositors'], ['page', 'pages'], ['ink', 'inks'], ['margin', 'margins'], ['edition', 'editions'], ['ream', 'reams'], ['vat', 'vats'], ['folio', 'folios']],
    adjectives: ['laid', 'wove', 'hand-made', 'printed', 'leaded', 'justified', 'damp', 'calendered'],
    people: ['the printer Baskerville', 'Nicolas-Louis Robert', 'the papermaker Whatman', 'Aldus Manutius'],
    places: ['Fabriano', 'Venice', 'Maidstone', 'the Plantin office in Antwerp'],
    terms: [['paper', ['laid', 'wove', 'machine-made']], ['watermark', []], ['press', ['hand', 'cylinder']], ['type', ['casting of', 'roman', 'italic']], ['imposition', []]],
  },
  {
    title: 'Bells and Sound',
    nouns: [['bell', 'bells'], ['tower', 'towers'], ['clapper', 'clappers'], ['peal', 'peals'], ['ringer', 'ringers'], ['note', 'notes'], ['partial', 'partials'], ['frame', 'frames'], ['rope', 'ropes'], ['wheel', 'wheels'], ['foundry', 'foundries'], ['change', 'changes'], ['carillon', 'carillons'], ['hum', 'hums'], ['echo', 'echoes'], ['octave', 'octaves']],
    adjectives: ['bronze', 'tuned', 'cracked', 'resonant', 'muffled', 'harmonic', 'heavy', 'treble'],
    people: ['the founder Rudhall', 'Fabian Stedman', 'Lord Rayleigh', 'the tuner Simpson'],
    places: ['Loughborough', 'Whitechapel', 'Mechelen', 'a parish tower in Norfolk'],
    terms: [['bell', ['tuning of', 'casting of', 'strike note']], ['change ringing', ['method', 'peal']], ['partial', ['hum', 'tierce']], ['carillon', []], ['resonance', []]],
  },
  {
    title: 'Salt and Trade',
    nouns: [['pan', 'pans'], ['brine', 'brines'], ['mine', 'mines'], ['merchant', 'merchants'], ['tax', 'taxes'], ['road', 'roads'], ['crystal', 'crystals'], ['spring', 'springs'], ['barrel', 'barrels'], ['cargo', 'cargoes'], ['fishery', 'fisheries'], ['ledger', 'ledgers'], ['toll', 'tolls'], ['market', 'markets'], ['caravan', 'caravans'], ['warehouse', 'warehouses']],
    adjectives: ['evaporated', 'rock', 'coarse', 'taxed', 'preserved', 'coastal', 'inland', 'refined'],
    people: ['the merchant Fugger', 'a salt officer of Cheshire', 'the chemist Leblanc', 'the trader Pegolotti'],
    places: ['Hallstatt', 'Droitwich', 'Wieliczka', 'the lagoons of Venice'],
    terms: [['salt', ['rock', 'evaporated', 'tax on']], ['brine', []], ['trade route', []], ['preservation', ['of fish']], ['mine', ['salt']]],
  },
  {
    title: 'Weather and Wind',
    nouns: [['wind', 'winds'], ['barometer', 'barometers'], ['front', 'fronts'], ['cloud', 'clouds'], ['gale', 'gales'], ['isobar', 'isobars'], ['forecast', 'forecasts'], ['cyclone', 'cyclones'], ['station', 'stations'], ['observation', 'observations'], ['rain', 'rains'], ['gauge', 'gauges'], ['chart', 'charts'], ['current', 'currents'], ['season', 'seasons'], ['squall', 'squalls']],
    adjectives: ['prevailing', 'cyclonic', 'humid', 'polar', 'tropical', 'barometric', 'stormy', 'settled'],
    people: ['Admiral FitzRoy', 'Luke Howard', 'Vilhelm Bjerknes', 'the observer Glaisher'],
    places: ['the Bergen school', 'the Meteorological Office', 'Kew Observatory', 'the North Atlantic'],
    terms: [['barometer', ['aneroid', 'mercury']], ['cyclone', ['tropical', 'extratropical']], ['forecast', ['numerical', 'storm warnings']], ['cloud', ['classification of']], ['front', ['cold', 'warm', 'occluded']]],
  },
  {
    title: 'Gardens and Botany',
    nouns: [['garden', 'gardens'], ['seed', 'seeds'], ['herbarium', 'herbaria'], ['specimen', 'specimens'], ['greenhouse', 'greenhouses'], ['root', 'roots'], ['bed', 'beds'], ['leaf', 'leaves'], ['hybrid', 'hybrids'], ['collector', 'collectors'], ['catalogue', 'catalogues'], ['graft', 'grafts'], ['flower', 'flowers'], ['bulb', 'bulbs'], ['soil', 'soils'], ['orchard', 'orchards']],
    adjectives: ['botanical', 'pressed', 'exotic', 'hardy', 'flowering', 'cultivated', 'dried', 'wild'],
    people: ['Carl Linnaeus', 'Joseph Banks', 'the gardener Paxton', 'the collector Wilson'],
    places: ['Kew', 'Uppsala', 'Chatsworth', 'the Jardin des Plantes'],
    terms: [['herbarium', []], ['classification', ['binomial', 'Linnaean']], ['greenhouse', ['heating of']], ['seed', ['collecting', 'dormancy of']], ['hybrid', []]],
  },
  {
    title: 'Stars and Navigation',
    nouns: [['star', 'stars'], ['sextant', 'sextants'], ['horizon', 'horizons'], ['almanac', 'almanacs'], ['latitude', 'latitudes'], ['bearing', 'bearings'], ['chart', 'charts'], ['compass', 'compasses'], ['sight', 'sights'], ['log', 'logs'], ['position', 'positions'], ['altitude', 'altitudes'], ['voyage', 'voyages'], ['reckoning', 'reckonings'], ['planet', 'planets'], ['quadrant', 'quadrants']],
    adjectives: ['celestial', 'nautical', 'magnetic', 'dead', 'polar', 'meridian', 'corrected', 'observed'],
    people: ['the navigator Bowditch', 'John Hadley', 'Captain Cook', 'the astronomer Halley'],
    places: ['the Cape of Good Hope', 'the Nautical Almanac Office', 'the Scilly Isles', 'the Pacific'],
    terms: [['sextant', []], ['latitude', ['by Pole Star', 'by noon sight']], ['dead reckoning', []], ['almanac', ['nautical']], ['compass', ['variation of', 'deviation of']]],
  },
  {
    title: 'Numbers and Calculation',
    nouns: [['table', 'tables'], ['logarithm', 'logarithms'], ['computer', 'computers'], ['abacus', 'abaci'], ['error', 'errors'], ['digit', 'digits'], ['series', 'series'], ['engine', 'engines'], ['ruler', 'rulers'], ['register', 'registers'], ['product', 'products'], ['method', 'methods'], ['column', 'columns'], ['difference', 'differences'], ['algorithm', 'algorithms'], ['proof', 'proofs']],
    adjectives: ['numerical', 'tabulated', 'mechanical', 'decimal', 'binary', 'approximate', 'exact', 'printed'],
    people: ['John Napier', 'Charles Babbage', 'Ada Lovelace', 'the computer Henrietta Leavitt'],
    places: ['the Nautical Almanac', 'the Cambridge Observatory', 'the Bureau du Cadastre', 'a counting house in Florence'],
    terms: [['logarithm', ['tables of', 'natural']], ['difference engine', []], ['error', ['rounding', 'propagation of']], ['slide rule', []], ['algorithm', []]],
  },
];

const ADJ = [
  'careful', 'remarkable', 'ordinary', 'early', 'later', 'considerable', 'familiar', 'elaborate',
  'simple', 'difficult', 'reliable', 'curious', 'practical', 'general', 'particular', 'modern',
  'ancient', 'obvious', 'subtle', 'expensive', 'patient', 'detailed', 'regular', 'irregular',
  'important', 'neglected', 'surprising', 'necessary', 'common', 'unusual', 'gradual', 'sudden',
  'local', 'national', 'standard', 'rough', 'precise', 'sustained', 'systematic', 'occasional',
];
const ADV = [
  'gradually', 'carefully', 'eventually', 'consequently', 'nevertheless', 'remarkably', 'usually',
  'occasionally', 'clearly', 'surprisingly', 'often', 'rarely', 'certainly', 'probably',
  'largely', 'slowly', 'quickly', 'steadily', 'in practice', 'in principle', 'for a time',
];
const VPAST = [
  'changed', 'measured', 'described', 'improved', 'replaced', 'recorded', 'examined', 'explained',
  'reduced', 'extended', 'divided', 'controlled', 'tested', 'compared', 'transformed', 'revealed',
  'limited', 'shaped', 'carried', 'supported', 'challenged', 'simplified', 'complicated',
  'established', 'followed', 'questioned', 'preserved', 'adjusted', 'determined', 'anticipated',
];
const VPRES = [
  'depends on', 'affects', 'reflects', 'governs', 'resembles', 'requires', 'limits', 'determines',
  'outlasts', 'complicates', 'explains', 'follows', 'shapes', 'supports', 'reveals', 'conceals',
];
const VPRES_PLURAL = [
  'depend on', 'affect', 'reflect', 'govern', 'resemble', 'require', 'limit', 'determine',
  'outlast', 'complicate', 'explain', 'follow', 'shape', 'support', 'reveal', 'conceal',
];
const REPORT = ['argued', 'showed', 'claimed', 'noticed', 'suspected', 'demonstrated', 'insisted', 'proposed', 'concluded', 'doubted'];
const OPENERS = [
  'At first', 'In the end', 'For a long time', 'By the middle of the century', 'In practice',
  'Even so', 'Before long', 'On the other hand', 'Within a generation', 'Seen in this light',
  'To begin with', 'As a rule', 'Not surprisingly', 'For the same reason', 'In most cases',
  'Over the following decades', 'Afterwards', 'At about the same time', 'In this respect',
];
const LINKS = ['and', 'but', 'yet', 'so', 'while', 'although', 'because', 'whereas'];
const GENERAL_NOUNS: Array<[string, string]> = [
  ['method', 'methods'], ['problem', 'problems'], ['result', 'results'], ['record', 'records'],
  ['practice', 'practices'], ['instrument', 'instruments'], ['account', 'accounts'],
  ['question', 'questions'], ['difference', 'differences'], ['measurement', 'measurements'],
  ['workshop', 'workshops'], ['design', 'designs'], ['report', 'reports'], ['tradition', 'traditions'],
  ['improvement', 'improvements'], ['failure', 'failures'], ['experiment', 'experiments'],
  ['principle', 'principles'], ['detail', 'details'], ['estimate', 'estimates'],
];
const QUANT = ['Most', 'Many', 'Some', 'A few', 'Several', 'Nearly all', 'Few', 'Half'];
const NUMBERS = ['two', 'three', 'four', 'five', 'six', 'seven', 'a dozen', 'twenty', 'a hundred', 'several hundred'];

const FIRST = ['Anne', 'Thomas', 'Margaret', 'William', 'Elena', 'Jan', 'Ingrid', 'Pierre', 'Sofia', 'Henry', 'Clara', 'Georg', 'Lucia', 'Mark', 'Ruth', 'Paul', 'Akira', 'Maria', 'David', 'Hannah', 'Oskar', 'Isabel', 'Felix', 'Nora'];
const LAST = ['Ashworth', 'Bellamy', 'Carver', 'Dunmore', 'Ellison', 'Fairbairn', 'Garrod', 'Hallam', 'Ireton', 'Jessop', 'Kemble', 'Lister', 'Marlowe', 'Northcote', 'Oakley', 'Prentice', 'Quayle', 'Rushton', 'Selwyn', 'Thorne', 'Upjohn', 'Vickery', 'Whitlock', 'Yardley', 'Ziegler', 'Moreau', 'Lindqvist', 'Okafor', 'Tanaka', 'Rossi'];
const JOURNALS = ['Journal of Historical Technology', 'Annals of Science', 'Transactions of the Society of Engineers', 'Studies in the History of Instruments', 'Quarterly Review of Natural Philosophy', 'Bulletin of Applied Mathematics', 'Notes and Records', 'Technology and Culture'];
const PUBLISHERS = [['Clarendon Press', 'Oxford'], ['Cambridge University Press', 'Cambridge'], ['John Murray', 'London'], ['MIT Press', 'Cambridge, Mass.'], ['Springer', 'Berlin'], ['University of Chicago Press', 'Chicago'], ['Gauthier-Villars', 'Paris']] as const;
const TITLE_WORDS = ['History', 'Theory', 'Practice', 'Origins', 'Measurement', 'Instruments', 'Methods', 'Art', 'Science', 'Survey', 'Account', 'Elements', 'Principles', 'Treatise'];

// ---------------------------------------------------------------- text helpers

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function article(word: string): string {
  return /^[aeiou]/i.test(word) && !/^(one|uni|use|eu)/i.test(word) ? 'an' : 'a';
}

/** Characters that LaTeX treats specially are never produced; this guards the invariant. */
function checkPlain(s: string): string {
  if (/[#$%&_^~]/.test(s.replace(/\\[a-z]+|~|\$[^$]*\$/gi, ''))) throw new Error(`unescaped special character in ${s}`);
  return s;
}

/** Commands whose arguments must not be broken across lines, because they are read verbatim. */
const PROTECTED = /\\(?:index|cite|ref|pageref|eqref|label)(?:\[[^\]]*\])?\{[^{}]*\}/g;
const HARD_SPACE = '\u0001';

/**
 * Fill text at `column`, greedily, with `indent` spaces before the first line and `hanging`
 * before the others. Spaces inside the arguments of `\index`, `\cite`, `\ref` and the like are never broken.
 */
export function fill(text: string, column = 80, indent = 0, hanging = indent): string {
  const words = text
    .replace(PROTECTED, (m) => m.replace(/ /g, HARD_SPACE))
    .split(/\s+/)
    .filter((w) => w !== '');
  const pad = ' '.repeat(hanging);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    if (line === '') line = (lines.length === 0 ? ' '.repeat(indent) : pad) + w;
    else if (line.length + 1 + w.length <= column) line += ` ${w}`;
    else {
      lines.push(line);
      line = pad + w;
    }
  }
  if (line !== '') lines.push(line);
  return lines.join('\n').replaceAll(HARD_SPACE, ' ');
}

// ---------------------------------------------------------------- the plan

interface SectionPlan {
  label: string;
  title: string;
  equations: string[];
  figures: string[];
  tables: string[];
  subsections: string[];
}

interface ChapterPlan {
  n: number;
  file: string;
  label: string;
  theme: Theme;
  sections: SectionPlan[];
}

interface Plan {
  chapters: ChapterPlan[];
  bibKeys: string[];
  allLabels: Array<{ label: string; kind: 'chapter' | 'section' | 'equation' | 'figure' | 'table'; chapter: number }>;
}

const SECTION_TITLES = [
  'Beginnings', 'The first attempts', 'A question of accuracy', 'Materials', 'Tools of the trade',
  'Rules of thumb', 'Measurement', 'The role of the state', 'Failures', 'A new method',
  'Standards', 'Costs', 'Maintenance', 'Records and archives', 'The wider world', 'Rivals',
  'Teaching the craft', 'Theory and practice', 'Scale', 'Later developments', 'An assessment',
  'Unanswered questions',
];

function two(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function makePlan(rng: Rng, scale: number): Plan {
  const chapters: ChapterPlan[] = [];
  const allLabels: Plan['allLabels'] = [];
  for (let c = 1; c <= 12; c++) {
    const theme = THEMES[c - 1] as Theme;
    const label = `ch:${two(c)}`;
    allLabels.push({ label, kind: 'chapter', chapter: c });
    const nSections = rng.int(5, 7);
    const titles = rng.shuffle([...SECTION_TITLES]).slice(0, nSections);
    const sections: SectionPlan[] = [];
    let eq = 0;
    let fig = 0;
    let tab = 0;
    for (let s = 1; s <= nSections; s++) {
      const sec: SectionPlan = { label: `sec:${two(c)}.${s}`, title: titles[s - 1] as string, equations: [], figures: [], tables: [], subsections: [] };
      allLabels.push({ label: sec.label, kind: 'section', chapter: c });
      const nEq = rng.int(0, 2);
      for (let k = 0; k < nEq; k++) {
        sec.equations.push(`eq:${two(c)}.${++eq}`);
        allLabels.push({ label: `eq:${two(c)}.${eq}`, kind: 'equation', chapter: c });
      }
      if (rng.chance(0.45 * Math.min(1, scale))) {
        sec.figures.push(`fig:${two(c)}.${++fig}`);
        allLabels.push({ label: `fig:${two(c)}.${fig}`, kind: 'figure', chapter: c });
      }
      if (rng.chance(0.3 * Math.min(1, scale))) {
        sec.tables.push(`tab:${two(c)}.${++tab}`);
        allLabels.push({ label: `tab:${two(c)}.${tab}`, kind: 'table', chapter: c });
      }
      const nSub = rng.int(1, 3);
      for (let k = 0; k < nSub; k++) sec.subsections.push(cap(`${rng.pick(ADJ)} ${rng.pick(theme.nouns)[1]}`));
      sections.push(sec);
    }
    chapters.push({ n: c, file: `chapters/ch${two(c)}.tex`, label, theme, sections });
  }
  const bibKeys: string[] = [];
  const used = new Set<string>();
  for (let i = 0; i < 120; i++) {
    let key = `${rng.pick(LAST).toLowerCase()}${rng.int(1850, 2024)}`;
    while (used.has(key)) key += 'a';
    used.add(key);
    bibKeys.push(key);
  }
  return { chapters, bibKeys, allLabels };
}

// ---------------------------------------------------------------- prose

class Writer {
  readonly rng: Rng;
  readonly plan: Plan;
  readonly chapter: ChapterPlan;
  footnotesSinceStart = 0;

  constructor(rng: Rng, plan: Plan, chapter: ChapterPlan) {
    this.rng = rng;
    this.plan = plan;
    this.chapter = chapter;
  }

  noun(plural = false): string {
    const r = this.rng;
    const pair = r.chance(0.7) ? r.pick(this.chapter.theme.nouns) : r.pick(GENERAL_NOUNS);
    return plural ? pair[1] : pair[0];
  }

  adj(): string {
    const r = this.rng;
    return r.chance(0.4) ? r.pick(this.chapter.theme.adjectives) : r.pick(ADJ);
  }

  np(plural = false, definite = true): string {
    const r = this.rng;
    const n = this.noun(plural);
    const a = r.chance(0.55) ? `${this.adj()} ` : '';
    if (plural) return definite && r.chance(0.6) ? `the ${a}${n}` : `${a}${n}`;
    return definite ? `the ${a}${n}` : `${article(a || n)} ${a}${n}`;
  }

  indexed(): string {
    const r = this.rng;
    const [term, subs] = r.pick(this.chapter.theme.terms);
    if (subs.length > 0 && r.chance(0.5)) return `\\index{${term}!${r.pick(subs)}}`;
    return `\\index{${term}}`;
  }

  person(): string {
    return this.rng.pick(this.chapter.theme.people);
  }

  /** A reference to some label in the book, forward or backward. */
  reference(): string {
    const r = this.rng;
    const target = r.pick(this.plan.allLabels);
    const where = target.chapter === this.chapter.n ? 'above' : target.chapter < this.chapter.n ? 'earlier' : 'later';
    switch (target.kind) {
      case 'chapter':
        return r.chance(0.5)
          ? `(see Chapter~\\ref{${target.label}})`
          : `as Chapter~\\ref{${target.label}} ${where === 'later' ? 'will show' : 'showed'}`;
      case 'section':
        return r.chance(0.5)
          ? `(Section~\\ref{${target.label}}, page~\\pageref{${target.label}})`
          : `as ${where === 'later' ? 'we shall see' : 'we saw'} in Section~\\ref{${target.label}}`;
      case 'equation':
        return `by equation~\\eqref{${target.label}}`;
      case 'figure':
        return `(Figure~\\ref{${target.label}} on page~\\pageref{${target.label}})`;
      case 'table':
        return `(Table~\\ref{${target.label}})`;
    }
  }

  cite(): string {
    const r = this.rng;
    const k = r.pick(this.plan.bibKeys);
    return r.chance(0.2) ? `\\cite[p.~${r.int(3, 400)}]{${k}}` : r.chance(0.15) ? `\\cite{${k},${r.pick(this.plan.bibKeys)}}` : `\\cite{${k}}`;
  }

  inlineMath(): string {
    const r = this.rng;
    switch (r.int(0, 7)) {
      case 0:
        return `$n = ${r.int(2, 60)}$`;
      case 1:
        return `$x_{${r.int(1, 9)}} < x_{${r.int(10, 20)}}$`;
      case 2:
        return `$\\alpha \\approx ${r.int(1, 9)}.${r.int(0, 99)}$`;
      case 3:
        return `$f(t) = a\\cos(\\omega t + \\phi)$`;
      case 4:
        return `$${r.int(2, 9)}^{${r.int(2, 12)}}$`;
      case 5:
        return `$\\frac{${r.int(1, 9)}}{${r.int(10, 99)}}$`;
      case 6:
        return `$\\sqrt{${r.int(2, 200)}}$`;
      default:
        return `$\\Delta t = ${r.int(1, 30)}$~s`;
    }
  }

  sentence(): string {
    const r = this.rng;
    let s: string;
    switch (r.int(0, 13)) {
      case 0:
        s = `${cap(this.np())} ${r.pick(VPAST)} ${this.np(r.chance(0.4))} ${r.pick(['in', 'at', 'on', 'across', 'beyond', 'within'])} ${this.np(r.chance(0.3))}.`;
        break;
      case 1:
        s = `${r.pick(OPENERS)}, ${this.np()} ${r.pick(VPAST)} ${this.np(true)}, ${r.pick(LINKS)} ${this.np(true)} ${r.pick(['remained', 'became', 'seemed', 'grew'])} ${this.adj()}.`;
        break;
      case 2:
        s = `${cap(this.person())} ${r.pick(REPORT)} that ${this.np()} ${r.pick(VPRES)} ${this.np(r.chance(0.5))}.`;
        break;
      case 3:
        s = `${r.pick(QUANT)} of the ${this.noun(true)} ${r.pick(VPAST)} ${r.pick(['by', 'with', 'for', 'after'])} ${this.np()} were ${r.pick(['lost', 'kept', 'rebuilt', 'copied', 'forgotten', 'improved'])}.`;
        break;
      case 4:
        s = `${cap(r.pick(ADV))}, ${this.np(true)} ${r.pick(VPRES_PLURAL)} ${this.np()}.`;
        break;
      case 5:
        s = `In ${r.int(1550, 1950)} ${r.pick(this.chapter.theme.places)} ${r.pick(['saw', 'acquired', 'lost', 'became known for'])} ${this.np(false, false)}, and ${r.pick(NUMBERS)} ${this.noun(true)} followed within ${r.pick(['a decade', 'twenty years', 'a few months', 'a generation'])}.`;
        break;
      case 6:
        s = `The ${this.noun()} was ${r.pick(['never', 'rarely', 'not always', 'seldom'])} ${this.adj()}, ${r.pick(['and', 'but'])} ${this.np(true)} ${r.pick(VPAST)} it ${r.pick(ADV)}.`;
        break;
      case 7:
        s = `Why ${this.np(true)} ${r.pick(['should have', 'could not have', 'would have'])} ${r.pick(VPAST)} ${this.np()} is a question ${r.pick(['that has no simple answer', 'still argued over', 'worth asking', 'the sources do not settle'])}.`;
        break;
      case 8:
        s = `${cap(this.np())}, ${r.pick(['which', 'whose purpose'])} ${r.pick(['nobody', 'everyone', 'few', 'the makers'])} ${r.pick(['understood', 'questioned', 'recorded', 'expected'])}, ${r.pick(VPAST)} ${this.np(true)} ${r.pick(ADV)}.`;
        break;
      case 9:
        s = `It is ${r.pick(['tempting', 'easy', 'usual', 'misleading'])} to think of ${this.np(true)} as ${this.adj()}; in fact ${this.np(true)} ${r.pick(VPAST)} ${this.np()} as often as not.`;
        break;
      case 10:
        s = `${cap(this.np())} measured about ${r.int(2, 900)} ${r.pick(['feet', 'metres', 'inches', 'yards', 'paces'])}, ${r.pick(['roughly', 'almost exactly', 'perhaps'])} ${r.pick(['twice', 'half', 'a third of'])} what ${this.np()} had ${r.pick(['allowed', 'required', 'suggested'])}.`;
        break;
      case 11:
        s = `${r.pick(OPENERS)}, ${this.np(true)} ${r.pick(VPAST)} ${this.np()}${r.chance(0.5) ? ` ${this.reference()}` : ''}.`;
        break;
      case 12:
        s = `${cap(this.person())} ${r.pick(['wrote', 'complained', 'observed', 'remarked'])} that ${this.np(true)} ${r.pick(['were', 'had become', 'remained'])} \`\`${this.adj()} beyond all ${r.pick(['reason', 'expectation', 'use'])}''.`;
        break;
      default:
        s = `${cap(this.np(true))} ${r.pick(VPAST)} ${this.np()}, ${r.pick(['and the', 'but the', 'so the'])} ${this.noun()} ${r.pick(VPAST)} ${this.np(true)} in turn.`;
    }
    // Decorations, each occasional.
    if (r.chance(0.18)) s = s.replace(/\.$/, ` ${this.cite()}.`).replace(/'' (\\cite)/, "'' $1");
    if (r.chance(0.22)) s = s.replace(/^(\S+ \S+)/, `$1${this.indexed()}`);
    if (r.chance(0.06)) s = s.replace(/\.$/, `, with ${this.inlineMath()}.`);
    if (r.chance(0.07)) s = s.replace(/\.$/, ` ${this.reference()}.`);
    if (r.chance(0.04)) s = s.replace(/ (\w+)\.$/, ' \\emph{$1}.');
    return checkPlain(s);
  }

  paragraph(min = 4, max = 8): string {
    const r = this.rng;
    const n = r.int(min, max);
    const parts: string[] = [];
    for (let i = 0; i < n; i++) {
      let s = this.sentence();
      if (r.chance(0.035)) {
        this.footnotesSinceStart++;
        s = s.replace(/\.$/, `.\\footnote{${this.sentence()}${r.chance(0.5) ? ` ${this.sentence()}` : ''}}`);
      }
      parts.push(s);
    }
    return fill(parts.join(' '));
  }

  equation(label: string): string {
    const r = this.rng;
    const a = r.int(2, 9);
    const b = r.int(2, 9);
    const forms = [
      `h(t) = h_0 + \\sum_{k=1}^{${a}} A_k \\cos(\\omega_k t - \\phi_k)`,
      `T = 2\\pi \\sqrt{\\frac{L}{g}} \\left( 1 + \\frac{\\theta_0^2}{${a * 8}} \\right)`,
      `E = \\frac{1}{2} m v^2 + m g h, \\qquad v = \\frac{dx}{dt}`,
      `\\int_0^{${a}} f(x) \\, dx \\approx \\frac{h}{3} \\sum_{i=0}^{${b}} w_i f(x_i)`,
      `\\sigma = \\frac{M y}{I}, \\qquad I = \\frac{b d^3}{12}`,
      `n_1 \\sin\\theta_1 = n_2 \\sin\\theta_2`,
      `\\log_{10} (x y) = \\log_{10} x + \\log_{10} y`,
      `p(z) = p_0 \\exp\\left( -\\frac{M g z}{R T} \\right)`,
      `\\Delta \\lambda = \\lambda \\frac{v}{c}, \\qquad v \\ll c`,
      `x_{n+1} = x_n - \\frac{f(x_n)}{f'(x_n)}`,
    ];
    if (r.chance(0.3)) {
      return [
        '\\begin{align}',
        `  a_{${a}} &= ${a} b_{${b}} + ${b} c, \\label{${label}} \\\\`,
        `  b_{${b}} &= \\frac{a_{${a}} - ${b} c}{${a}}. \\notag`,
        '\\end{align}',
      ].join('\n');
    }
    return ['\\begin{equation}', `  ${r.pick(forms)}`, `  \\label{${label}}`, '\\end{equation}'].join('\n');
  }

  figure(label: string): string {
    const r = this.rng;
    const caption = `${cap(this.np())} ${r.pick(VPAST)} ${this.np(true)}, after a drawing of ${r.int(1600, 1950)}.`;
    const w = r.int(5, 9);
    const h = r.int(3, 6);
    return [
      `\\begin{figure}[${r.pick(['tbp', 'htbp', 't', 'p'])}]`,
      '  \\centering',
      `  \\setlength{\\unitlength}{1cm}`,
      `  \\begin{picture}(${w},${h})`,
      `    \\put(0,0){\\framebox(${w},${h}){}}`,
      `    \\put(${(w / 2) | 0},${(h / 2) | 0}){\\circle{${r.int(1, Math.min(w, h) - 1)}}}`,
      `    \\put(0.5,0.5){\\line(${r.int(1, 3)},1){${w - 1}}}`,
      '  \\end{picture}',
      fill(`\\caption{${caption}}`, 80, 2, 4),
      `  \\label{${label}}`,
      '\\end{figure}',
    ].join('\n');
  }

  table(label: string): string {
    const r = this.rng;
    const rows: string[] = [];
    const year0 = r.int(1600, 1900);
    for (let i = 0; i < r.int(4, 9); i++) {
      rows.push(`    ${year0 + i * r.int(3, 12)} & ${cap(this.noun())} & ${r.int(1, 999)} & ${r.int(0, 99)}.${r.int(0, 9)} \\\\`);
    }
    const caption = `${cap(this.np(true))} recorded between ${year0} and ${year0 + 100}.`;
    return [
      `\\begin{table}[${r.pick(['tbp', 'htbp', 'b'])}]`,
      '  \\centering',
      '  \\begin{tabular}{rlrr}',
      '    \\hline',
      '    Year & Item & Count & Share (\\%) \\\\',
      '    \\hline',
      ...rows,
      '    \\hline',
      '  \\end{tabular}',
      fill(`\\caption{${caption}}`, 80, 2, 4),
      `  \\label{${label}}`,
      '\\end{table}',
    ].join('\n');
  }

  list(): string {
    const r = this.rng;
    const env = r.pick(['itemize', 'enumerate']);
    const items: string[] = [];
    for (let i = 0; i < r.int(3, 5); i++) items.push(fill(`\\item ${this.sentence()}`, 80, 2, 4));
    return [`\\begin{${env}}`, ...items, `\\end{${env}}`].join('\n');
  }

  quote(): string {
    return ['\\begin{quote}', fill(`${this.sentence()} ${this.sentence()}`, 80, 2), '\\end{quote}'].join('\n');
  }
}

function chapterText(rng: Rng, plan: Plan, ch: ChapterPlan, scale: number): string {
  const w = new Writer(rng, plan, ch);
  const out: string[] = ['% !TeX root = ../book.tex', `\\chapter{${ch.theme.title}}`, `\\label{${ch.label}}`, ''];
  out.push(w.paragraph(4, 7), '');
  out.push(w.paragraph(3, 6), '');
  const paras = (lo: number, hi: number): number => Math.max(1, Math.round(rng.int(lo, hi) * scale));
  for (const sec of ch.sections) {
    out.push(`\\section{${sec.title}}`, `\\label{${sec.label}}`, '');
    const blocks: string[] = [];
    for (let i = 0; i < paras(5, 8); i++) blocks.push(w.paragraph());
    for (const eq of sec.equations) blocks.splice(rng.int(1, blocks.length), 0, `${w.paragraph(2, 4)}\n${w.equation(eq)}\n${fill(`where ${w.np()} ${rng.pick(VPRES)} ${w.np()}.`)}`);
    for (const f of sec.figures) blocks.splice(rng.int(1, blocks.length), 0, w.figure(f));
    for (const t of sec.tables) blocks.splice(rng.int(1, blocks.length), 0, w.table(t));
    if (rng.chance(0.4)) blocks.splice(rng.int(1, blocks.length), 0, w.list());
    if (rng.chance(0.25)) blocks.splice(rng.int(1, blocks.length), 0, w.quote());
    out.push(blocks.join('\n\n'), '');
    for (const sub of sec.subsections) {
      out.push(`\\subsection{${sub}}`, '');
      for (let i = 0; i < paras(3, 6); i++) out.push(w.paragraph(), '');
    }
  }
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

function bibliography(rng: Rng, keys: readonly string[]): string {
  const entries: string[] = [];
  for (const key of keys) {
    const year = key.replace(/^\D+(\d{4})a*$/, '$1');
    const author = rng.int(0, 3) === 0
      ? `${rng.pick(LAST)}, ${rng.pick(FIRST)} and ${rng.pick(LAST)}, ${rng.pick(FIRST)}`
      : `${cap(key.replace(/\d.*$/, ''))}, ${rng.pick(FIRST)}`;
    const theme = rng.pick(THEMES);
    const title = `${rng.pick(['The', 'On the', 'A', 'Notes on the'])} ${rng.pick(TITLE_WORDS)} of ${rng.pick(theme.nouns)[1]}${rng.chance(0.4) ? `: ${cap(rng.pick(ADJ))} ${rng.pick(theme.nouns)[1]} and ${rng.pick(theme.nouns)[1]}` : ''}`;
    const fields: string[] = [`  author    = {${author}},`, `  title     = {${title}},`, `  year      = {${year}},`];
    let type: string;
    switch (rng.int(0, 3)) {
      case 0:
      case 1:
        type = 'article';
        fields.push(`  journal   = {${rng.pick(JOURNALS)}},`, `  volume    = {${rng.int(1, 120)}},`, `  pages     = {${rng.int(1, 300)}--${rng.int(301, 600)}},`);
        break;
      case 2: {
        type = 'book';
        const [publisher, address] = rng.pick(PUBLISHERS);
        fields.push(`  publisher = {${publisher}},`, `  address   = {${address}},`);
        break;
      }
      default: {
        type = 'incollection';
        const [publisher, address] = rng.pick(PUBLISHERS);
        fields.push(`  booktitle = {Essays on ${rng.pick(TITLE_WORDS)} and ${rng.pick(TITLE_WORDS)}},`, `  editor    = {${rng.pick(LAST)}, ${rng.pick(FIRST)}},`, `  publisher = {${publisher}},`, `  address   = {${address}},`, `  pages     = {${rng.int(1, 200)}--${rng.int(201, 400)}},`);
      }
    }
    entries.push(`@${type}{${key},\n${fields.map((f) => (f.length > 80 ? fill(f, 80, 14).replace(/^ {14}/, '') : f)).join('\n')}\n}`);
  }
  return `% Generated by corpus/lib/book300.ts. Every entry is fictitious.\n\n${entries.join('\n\n')}\n`;
}

function mainFile(plan: Plan): string {
  return [
    '% Generated by corpus/lib/book300.ts for benchmarks and the master oracle.',
    '\\documentclass[11pt]{book}',
    '',
    '\\usepackage[T1]{fontenc}',
    '\\usepackage{lmodern}',
    '\\usepackage{amsmath,amssymb}',
    '\\usepackage{pict2e}',
    '\\usepackage{makeidx}',
    '\\makeindex',
    '\\usepackage[hidelinks]{hyperref}',
    '',
    '% Uncomment to typeset one chapter (docs/12: includeonly switching).',
    '% \\includeonly{chapters/ch03}',
    '',
    '\\title{An Account of Instruments, Materials and Methods}',
    '\\author{A Generated Book for TeXforge}',
    '\\date{}',
    '',
    '\\begin{document}',
    '',
    '\\frontmatter',
    '\\maketitle',
    '\\tableofcontents',
    '\\listoffigures',
    '\\listoftables',
    '',
    '\\mainmatter',
    ...plan.chapters.map((c) => `\\include{${c.file.replace(/\.tex$/, '')}}`),
    '',
    '\\backmatter',
    '\\bibliographystyle{plain}',
    '\\bibliography{book}',
    '\\printindex',
    '',
    '\\end{document}',
    '',
  ].join('\n');
}

/** The book's files by project-relative path: `book.tex`, `book.bib`, `chapters/ch01.tex` … */
export function generateBook300(options: Book300Options): Map<string, string> {
  const scale = options.scale ?? 1;
  const planRng = Rng.derive(options.seed, 'plan');
  const plan = makePlan(planRng, scale);
  const files = new Map<string, string>();
  files.set('book.bib', bibliography(Rng.derive(options.seed, 'bib'), plan.bibKeys));
  files.set('book.tex', mainFile(plan));
  for (const ch of plan.chapters) files.set(ch.file, chapterText(Rng.derive(options.seed, `chapter ${ch.n}`), plan, ch, scale));
  return new Map([...files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
