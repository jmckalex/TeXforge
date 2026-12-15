// Writes corpus/.cache/book-300 (the generated 300-page book) if it is missing; prints its path.
import { getDocument, projectRoot } from '../../../../corpus/lib/corpus.ts';

console.log(projectRoot(getDocument('book-300')));
