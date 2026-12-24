// The picture session (docs/22 §3.3): one TikZ picture of a paper, typeset in the paper for the picture window.
export { createPictureSession, PictureSession } from './session.ts';
export type { PictureSessionOptions } from './session.ts';
export { checkPictureMessage, PICTURE_TEXT_MAX, SLIDE_MAX } from './messages.ts';
export { CAPTURE_MACROS_NAME, captureFile, captureMacros, captureState, defineHere, firstLine, markedPicture, slideHere, slidesFile } from './macros.ts';
export type { Opening } from './fork.ts';
export { lineAt, mapRange, pictureAround, textEdit } from './link.ts';
export type { Edit, Mapped, Range } from './link.ts';
