# Settings

Your own preferences are kept in TeXforge’s settings file, `settings.json`, in TeXforge’s data folder (on a Mac, `~/Library/Application Support/TeXforge`). A project’s settings, which travel with it, are in its `.texforge.toml`, and have a window of their own ([Project Settings](#project-settings)).

## The Settings window {#settings-window}

[[TeXforge → Settings…]] (on Windows and Linux, Help → Settings…) opens the Settings window: the settings in the table below, by section (Editor, Wrapping, Window, Snippets and Scripts, Notes, Bibliography Files, Saved Typesetting, AI Assistant, General), each with what it does. All but `tree.choice`, which changes nothing yet, and your keys for commands, which the Keyboard Shortcuts page changes ([Changing a key](#changing-a-key)). Beside Window, where Appearance is, **Themes** installs and chooses VS Code colour themes, which is how `ui.colorTheme` is set ([Colour themes](#colour-themes)). Next to it, **AI Side Bar** says who answers in the side bar, which is how the `ai` settings are set ([The AI side bar](#ai-side-bar)).

The sections are listed down the left of the window, and the one chosen is shown beside them, from its top, alone. Click a section’s name, or press Tab to reach the list and the Up and Down arrows to move through it. The window opens at the section you were last looking at; the first time after TeXforge starts, at Editor.

![The Settings window](settings)

A change applies at once, in every window, and is written to `settings.json`; there is nothing to confirm. A value that is not valid, such as a font size of 99, is not saved: the field is marked, with the reason beside it, until you mend it, and Escape gives back the value saved. While you look at another section, a red dot beside the section’s name says it still holds a value not saved; an amber dot, that `settings.json` has a value there TeXforge cannot use. When the settings change while the window is open (from a menu, or in the file by hand), the window shows the new values. **Open settings.json** opens the file itself.

## The settings file {#the-settings-file}

**Open settings.json**, in the Settings window, opens `settings.json` in the program your computer uses for JSON files, first writing into it any setting a newer version has added, so every setting is there to be changed. A change applies to every window as soon as the file is saved. Many settings are also changed from the menus, which write the file for you. Whatever writes the file keeps the entries TeXforge does not know.

A value that is not valid is ignored, with a warning, and the default used instead; the rest of the file still applies. A file that is not JSON at all is set aside under a new name, never overwritten, and the defaults are used.

## Every setting {#every-setting}

@generated(settings)

## What TeXforge keeps for itself {#kept-by-texforge}

These entries are written by TeXforge, and there is no need to change them by hand.

@generated(settings-internal)

Your permissions for projects to run programs, and the files outside projects you have allowed them to read, are kept in files of their own beside `settings.json`, never in a project ([Files outside the project and programs](#permissions)). So are the keys you save for model servers, encrypted, in `ai-keys.json` ([Another server](#ai-bar-server)); the time of the last automatic check for a newer version and a version you chose to skip, in `updates.json` ([Updates](#updates)); each project’s tabs, cursors, open folders and place in the preview, with the preview’s zoom and layout, in `project-view.json`; and the pages each project showed last, in the `last-pages` folder, at most 64 MiB for a project and 256 MiB in all ([Opening a project again](#opening-again)). Deleting `project-view.json` or the folder loses nothing but these. Each document’s saved typesetting is in the `typeset-cache` folder of the data folder, within the room the settings give it ([Saved typesetting](#saved-typesetting)); **Clear**, in the Settings window’s Saved Typesetting section, empties it, and so does deleting the folder while TeXforge is not running.

## A project’s settings and yours {#project-and-user-settings}

The project’s `.texforge.toml` comes first for what it sets: its `[wrap]` table wins over your `editor.wrap`, key by key. Everything personal (key bindings, fonts, your keys for commands, the appearance, and whether projects may read outside their folders) is yours alone, and a project cannot change it.
