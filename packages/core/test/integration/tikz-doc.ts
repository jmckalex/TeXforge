/** The made-up document of the TikZ figure tests (docs/19 §9.2): four pictures under prefix=figures/. */
export const DOC = String.raw`\documentclass{article}
\usepackage{tikz}
\usetikzlibrary{external}
\tikzexternalize[prefix=figures/]
\begin{document}
Before the pictures.

\tikzsetnextfilename{circle}
\begin{tikzpicture}\draw (0,0) circle (1cm);\end{tikzpicture}

Text \begin{tikzpicture}[baseline=-0.5ex]\fill (0,0) rectangle (0.3,0.3);\end{tikzpicture} inline.

\begin{tikzpicture}\fill[blue, opacity=0.5] (0,0) rectangle (2,1);\end{tikzpicture}

\begin{figure}\centering
\begin{tikzpicture}\draw[->] (0,0) -- (2,0);\end{tikzpicture}
\caption{A float}\label{fig:float}
\end{figure}
See Figure~\ref{fig:float}.
\end{document}
`;

export const NAMES = ['figures/circle', 'figures/main-figure0', 'figures/main-figure1', 'figures/main-figure2'];
