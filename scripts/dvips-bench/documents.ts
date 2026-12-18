// The benchmark's documents: made up here, so that nothing real is ever measured or copied. Each
// has a word on its first page (FIRSTMARK) and one on its last (LASTMARK) that the edits change.
import fs from 'node:fs';
import path from 'node:path';

export interface BenchDocument {
  name: string;
  what: string;
  tex: string;
}

/** Deterministic filler text: `n` sentences from a small vocabulary, varied by `seed`. */
function prose(seed: number, n: number): string {
  const words = ('the picture shows a curve drawn by the interpreter while the text around it is set by TeX in the usual way ' +
    'each line of the paragraph is broken where the badness is least and the figure floats to the top of a page ' +
    'colour and line width come from the parameters given to the macro and a node is a named point on the page').split(' ');
  let x = seed * 7919 + 17;
  const next = () => (x = (x * 1103515245 + 12345) % 2147483648);
  const out: string[] = [];
  for (let s = 0; s < n; s++) {
    const len = 9 + (next() % 9);
    const w: string[] = [];
    for (let i = 0; i < len; i++) w.push(words[next() % words.length]!);
    const t = w.join(' ');
    out.push(t[0]!.toUpperCase() + t.slice(1) + '.');
  }
  return out.join(' ');
}

const onePicture = String.raw`% !TeX program = latex
\documentclass{article}
\usepackage{pstricks}
\pagestyle{empty}
\begin{document}
A single picture, drawn by PostScript. FIRSTMARK alpha.

\begin{center}
\begin{pspicture}(0,0)(10,8)
  \psgrid[subgriddiv=2,gridlabels=0pt,gridcolor=lightgray,subgridcolor=lightgray](0,0)(10,8)
  \pscircle[linecolor=red,linewidth=1.5pt,fillstyle=solid,fillcolor=yellow](2.5,4){1.8}
  \psframe[fillstyle=hlines,hatchcolor=blue,hatchangle=30](5,1)(9,4.5)
  \pspolygon[fillstyle=solid,fillcolor=green](1,7)(3,7.8)(5.5,7)(4,6)
  \psbezier[linewidth=2pt,linecolor=magenta]{->}(0.5,0.5)(3,8)(6,0)(9.5,7.5)
  \pswedge[fillstyle=solid,fillcolor=cyan](7.5,6.2){1.4}{20}{160}
  \psellipse[linestyle=dashed](5,4)(4.5,3.5)
  \rput(5,0.4){A picture drawn by PostScript. LASTMARK omega.}
\end{pspicture}
\end{center}
\end{document}
`;

function pictures24(): string {
  const pages: string[] = [];
  for (let k = 1; k <= 24; k++) {
    const mark = k === 1 ? ' FIRSTMARK alpha.' : k === 24 ? ' LASTMARK omega.' : '';
    const a = (k * 15) % 360;
    pages.push(String.raw`\section*{Picture ${k}}
${prose(k, 6)}${mark}

\begin{center}
\begin{pspicture}(-4,-3)(4,3)
  \psgrid[subgriddiv=1,gridlabels=0pt,gridcolor=lightgray](-4,-3)(4,3)
  \rput{${a}}(0,0){\psframe[fillstyle=solid,fillcolor=yellow,linecolor=blue](-2,-1)(2,1)}
  \pscurve[linecolor=red,linewidth=1.2pt]{->}(-3.5,-2)(-1,${(k % 5) - 2})(1,2)(3.5,-1)
  \pswedge[fillstyle=vlines,hatchcolor=green](${(k % 3) - 1},-1.5){1.2}{${a}}{${a + 120}}
  \multido{\i=0+30}{12}{\rput{\i}(0,0){\psline[linecolor=gray](2.2,0)(2.8,0)}}
  \rput(0,-2.6){Picture ${k}, turned ${a} degrees}
\end{pspicture}
\end{center}

${prose(k + 100, 5)}
\newpage`);
  }
  return String.raw`% !TeX program = latex
\documentclass{article}
\usepackage{pstricks,multido}
\begin{document}
${pages.join('\n\n')}
\end{document}
`;
}

const plot3d = String.raw`% !TeX program = latex
\documentclass{article}
\usepackage{pstricks,pst-plot,pst-3dplot}
\pagestyle{empty}
\begin{document}
A surface and its contours, computed by the PostScript interpreter. FIRSTMARK alpha.

\begin{center}
\begin{pspicture}(-6,-4)(6,6)
  \psset{Alpha=40,Beta=25}
  \pstThreeDCoor[xMin=-4,xMax=4,yMin=-4,yMax=4,zMin=0,zMax=4,linecolor=gray]
  \psplotThreeD[plotstyle=line,linecolor=blue,linewidth=0.3pt,xPlotpoints=60,yPlotpoints=60](-3,3)(-3,3){%
    x dup mul y dup mul add sqrt 100 mul cos 1.5 mul 2 add}
\end{pspicture}
\end{center}

\begin{center}
\psset{xunit=1.6cm,yunit=1.6cm}
\begin{pspicture}(-0.3,-1.6)(6.6,1.8)
  \psaxes[Dx=1,Dy=1]{->}(0,0)(-0.2,-1.5)(6.5,1.6)
  \psplot[linecolor=red,plotpoints=4000]{0}{6.28}{x 573 mul sin x 57.2958 mul cos mul}
  \psplot[linecolor=blue,plotpoints=4000]{0}{6.28}{x 1146 mul sin 0.5 mul 2.71828 x -0.3 mul exp mul}
  \parametricplot[linecolor=green,plotpoints=3000]{0}{360}{t 7 mul cos 0.8 mul 3 add t 5 mul sin 0.8 mul}
\end{pspicture}
\end{center}
LASTMARK omega.
\end{document}
`;

function nodes(): string {
  const n = 10;
  const rows: string[] = [];
  for (let i = 0; i < n; i++) {
    const cells: string[] = [];
    for (let j = 0; j < n; j++) cells.push(String.raw`\circlenode{n${i}x${j}}{\small ${i * n + j}}`);
    rows.push(cells.join(' & '));
  }
  const links: string[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (j + 1 < n) links.push(String.raw`\ncline{->}{n${i}x${j}}{n${i}x${j + 1}}`);
      if (i + 1 < n) links.push(String.raw`\ncarc[linecolor=blue]{->}{n${i}x${j}}{n${i + 1}x${j}}`);
      if (i + 1 < n && j + 1 < n && (i + j) % 3 === 0) links.push(String.raw`\nccurve[linecolor=red,angleA=0,angleB=90]{n${i}x${j}}{n${i + 1}x${j + 1}}`);
    }
  }
  const inline: string[] = [];
  for (let k = 0; k < 30; k++) {
    inline.push(String.raw`${prose(k + 300, 2)} Here is \rnode{a${k}}{a word} and, a little later, \rnode{b${k}}{another word}.\nccurve[linecolor=red,nodesep=2pt,ncurv=0.7]{->}{a${k}}{b${k}}`);
  }
  return String.raw`% !TeX program = latex
\documentclass{article}
\usepackage{pstricks,pst-node}
\begin{document}
\section*{A grid of nodes}
One hundred nodes, each joined to its neighbours. FIRSTMARK alpha.

\begin{center}
\psset{rowsep=0.45cm,colsep=0.45cm,arrows=->,nodesep=1pt}
\begin{psmatrix}
${rows.join(' \\\\\n')}
\end{psmatrix}
${links.join('\n')}
\end{center}
\newpage
\section*{Nodes in the text}
${inline.join('\n\n')}

LASTMARK omega.
\end{document}
`;
}

function textOnly(): string {
  const parts: string[] = [];
  for (let k = 1; k <= 30; k++) {
    parts.push(String.raw`\section{Section ${k}}
${prose(k + 500, 8)}${k === 1 ? ' FIRSTMARK alpha.' : ''}
\begin{equation}
  \int_0^{${k}} e^{-x^2}\,dx = \sum_{n=0}^{\infty} \frac{(-1)^n ${k}^{2n+1}}{n!\,(2n+1)}
\end{equation}
${prose(k + 600, 10)}`);
  }
  return String.raw`% !TeX program = latex
\documentclass{article}
\usepackage{amsmath}
\begin{document}
${parts.join('\n\n')}

LASTMARK omega.
\end{document}
`;
}

export const DOCUMENTS: BenchDocument[] = [
  { name: 'one-picture', what: 'a 1-page PSTricks picture', tex: onePicture },
  { name: 'pictures-24', what: '24 pages, a PSTricks picture on each', tex: pictures24() },
  { name: 'plot-3d', what: 'a heavy pst-plot and pst-3dplot page', tex: plot3d },
  { name: 'nodes', what: 'pst-node: 100 nodes and their connections, then nodes in the text', tex: nodes() },
  { name: 'text-only', what: 'ordinary text and equations on the dvips route', tex: textOnly() },
];

/** Each document as `<dir>/<name>/main.tex` (a fresh folder each time). */
export function writeDocuments(dir: string, only?: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of DOCUMENTS) {
    if (only && !only.includes(d.name)) continue;
    const root = path.join(dir, d.name);
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'main.tex'), d.tex);
    out.set(d.name, root);
  }
  return out;
}
