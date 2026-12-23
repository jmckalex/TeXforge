/**
 * <bib-search>'s styles, adopted by its shadow root (a constructed stylesheet: the window's CSP
 * allows no inline <style>). The layout and class names are bib-search's; the look is the app's:
 * its interface font, its colours (the custom properties of bib-panel.css, which the shadow tree
 * inherits, light and dark), its controls, nothing fetched (bib-search's web fonts are gone).
 */

export const BIB_SEARCH_STYLES = `
:host {
  display: flex;
  flex-direction: column;
  min-height: 0;
  font: 13px var(--ui);
  color: var(--fg);
}

.container {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  background: var(--bg);
}

/* ---------------------------------------------------------------- search bar */

.search-bar {
  display: flex;
  gap: 6px;
  padding: 8px 10px 6px;
}
.search-wrapper {
  flex: 1;
  position: relative;
  display: flex;
  align-items: center;
}
.search-input {
  width: 100%;
  font: inherit;
  padding: 4px 24px 4px 8px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--bg-cell);
  color: var(--fg);
  outline: none;
  -webkit-user-select: text;
  user-select: text;
}
.search-input:focus {
  outline: 2px solid color-mix(in srgb, var(--accent) 60%, transparent);
  outline-offset: -1px;
}
.search-input::placeholder {
  color: var(--muted);
}
.clear-btn {
  position: absolute;
  right: 5px;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: color-mix(in srgb, var(--muted) 55%, transparent);
  color: var(--bg-cell);
  font-size: 12px;
  line-height: 1;
  cursor: default;
  display: none;
  align-items: center;
  justify-content: center;
}
.clear-btn:hover {
  background: var(--muted);
}
.clear-btn.visible {
  display: flex;
}

/* ---------------------------------------------------------------- buttons */

button {
  font: inherit;
  padding: 3px 10px;
  border: 1px solid var(--line);
  border-radius: 5px;
  background: var(--bg-cell);
  color: var(--fg);
  cursor: default;
}
button:hover:not(:disabled) {
  border-color: var(--accent);
}
button:disabled {
  opacity: 0.5;
}
button.secondary {
  padding: 1px 8px;
  background: transparent;
  color: var(--muted);
  border-color: transparent;
}
button.secondary:hover:not(:disabled) {
  color: var(--fg);
  background: color-mix(in srgb, var(--fg) 7%, transparent);
  border-color: transparent;
}
.action-btn {
  padding: 4px 14px;
  border: 0;
  border-radius: 6px;
  background: var(--accent-button, var(--accent));
  color: var(--accent-button-fg, #fff);
}
.action-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent-button, var(--accent)) 85%, var(--accent-button-shade, #000));
}

/* ---------------------------------------------------------------- toolbar */

.toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0 10px 6px;
  border-bottom: 1px solid var(--line);
  font-size: 12px;
}
.status {
  color: var(--muted);
}
.selection-controls {
  display: flex;
  gap: 2px;
}

/* ---------------------------------------------------------------- entries */

.entry-list {
  flex: 1 1 0;
  min-height: 0;
  overflow-y: auto;
  background: var(--bg-cell);
}
.entry {
  display: flex;
  gap: 9px;
  padding: 7px 10px;
  border-bottom: 1px solid color-mix(in srgb, var(--line) 60%, transparent);
  border-left: 2px solid transparent;
  cursor: default;
  content-visibility: auto;
  contain-intrinsic-size: auto 52px;
}
.entry:hover {
  background: color-mix(in srgb, var(--fg) 4%, transparent);
}
.entry.selected {
  background: color-mix(in srgb, var(--accent) 12%, var(--bg-cell));
}
.entry.active {
  border-left-color: var(--accent);
}
.checkbox {
  flex-shrink: 0;
  width: 13px;
  height: 13px;
  margin-top: 2px;
  border: 1px solid var(--muted);
  border-radius: 3px;
  background: var(--bg-cell);
  position: relative;
}
.checkbox.checked {
  background: var(--accent);
  border-color: var(--accent);
}
.checkbox.checked::after {
  content: '';
  position: absolute;
  left: 4px;
  top: 1px;
  width: 3px;
  height: 7px;
  border: solid var(--accent-fg, #fff);
  border-width: 0 1.5px 1.5px 0;
  transform: rotate(45deg);
}
.entry-content {
  flex: 1;
  min-width: 0;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.entry-content .title-whole,
.entry-content .venue {
  font-style: italic;
}
.entry-content .key {
  display: block;
  margin-top: 1px;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--muted);
}
.more {
  padding: 8px 10px;
  color: var(--muted);
  font-size: 12px;
}

/* ---------------------------------------------------------------- empty and error */

.empty,
.error {
  padding: 24px 16px;
  text-align: center;
  color: var(--muted);
  line-height: 1.5;
}
.error {
  color: var(--error);
}

/* ---------------------------------------------------------------- action bar */

.action-bar {
  padding: 7px 10px;
  border-top: 1px solid var(--line);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.output-mode {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: 12px;
}
.output-mode select {
  font-family: var(--mono);
  font-size: 12px;
  padding: 2px 4px;
  border: 1px solid var(--line);
  border-radius: 5px;
  background: var(--bg-cell);
  color: var(--fg);
}
`;
