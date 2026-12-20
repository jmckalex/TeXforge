/**
 * One-click fixes for common LaTeX errors (docs/09 §7 "Quick fixes"): plain functions and data,
 * no editor state and no DOM, so that main (the package index), the window (Problems, the error
 * marks, Apply Fix) and the tests share them.
 */

export { MAX_FIXES, closeMatches, quickFixes, type DefinedNames, type FixWorld, type QuickFix, type TextChange } from './plan.ts';
export { allowedDistance, corrections, nameDistance, MAX_CORRECTIONS } from './names.ts';
export {
  CLASS_COMMANDS, CLASS_ENVIRONMENTS, CONFLICTS, CURATED_PACKAGES, KERNEL_ENVIRONMENTS, NOT_IN_BASE, NOT_IN_BASE_PACKAGES, conflicts, curatedDefiners,
  curatedNames, isPopular, packageOptions, popularity, type PackageEntry,
} from './packages.ts';
export { columnOf, lastControlSequence, matchingEnd, openEnvironments, ownDefinitions, unclosedBrace, documentClass } from './scan.ts';
