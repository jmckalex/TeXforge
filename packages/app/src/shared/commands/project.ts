/**
 * The project's own settings: Project → Project Settings…, the project's `.texforge.toml` as a form
 * (main/project-settings-window.ts), at the end of the Project menu. Only for a project window.
 */

import type { Command } from './types.ts';

export const PROJECT_COMMANDS: Command[] = [
  {
    id: 'project.settings',
    title: 'Project Settings…',
    run: 'main',
    menu: { menu: 'Project', group: 'project-settings' },
    detail: 'The project’s main document, engine, hard wrap and bibliography program, kept in .texforge.toml',
  },
];
