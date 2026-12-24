/**
 * Features that are written but held back from a release. Off, a feature's way in is gone (its
 * menus, keys, right click, window, help pages), while its code stays and the tests of its models
 * still run; on again by changing its line here. The editor's half of a switch is set from here at
 * the start of each window that has an editor (`setTableEditing`, `setPictureEditing`).
 */

/**
 * The table editor (docs/25): Edit → Table and its keys, Tab between a table's cells, a paste into
 * cells, the Insert → Table… gallery, Edit Table's window and its right click, and the help's two
 * pages (05-tables, 0501-table-window). Held back from 0.8.1 (2026-12-23) for more work. Off, the
 * app is as 0.8.0 was here: Tidy Table in the Edit menu, Insert → Table… asking for rows and
 * columns, a paste in a table putting its rows after the cursor's. Turned back on: also the e2e
 * suites tables and table-window, and the help's table pictures.
 */
export const TABLE_EDITOR = false;

/**
 * The TikZ picture editor (docs/22, docs/24's tikz-cd mode, docs/26's pgfplots mode): Edit → Edit
 * Picture and its key, Insert → Picture…, Commutative Diagram… (and the toolbar's gallery of
 * diagrams it opens) and Plot…, Edit Picture on a right click in the editor and in the preview,
 * main's picture window (`picture:open` refused), and the help's TikZ chapter (0601-tikz-pictures
 * to 0616-tikz-troubleshooting). Held back from 0.8.1 (2026-12-23). Off, the app is as 0.8.0 was
 * here: TikZ is typeset and previewed as before, with no window to edit a picture in. Turned back
 * on: also the e2e suites picture, picture-main, diagrams, plots, edge-segments, edge-labels and
 * node-width, the help's TikZ pictures, and help-tikz.test.ts's checks of the chapter.
 */
export const TIKZ_EDITOR = false;
