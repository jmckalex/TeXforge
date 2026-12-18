/* tf_xdv_names.h -- forced (-include) on every xdvipdfmx source of libtfxdv.a.
 *
 * XeTeX is built with some of xdvipdfmx's own source files (numbers.c,
 * mfileio.c and the image readers it uses for \XeTeXpicfile), so the two
 * programs define these names twice when linked into one module.  The
 * library's copies are renamed; nothing else changes.  `main` becomes
 * tfxdv_main, which tf_xdv_convert calls.  system() is not renamed: the
 * library calls the module's (engines/src/tf_system.c in the engine).
 */
#ifndef TF_XDV_NAMES_H
#define TF_XDV_NAMES_H

#define main              tfxdv_main
#define check_for_bmp     tfxdv_check_for_bmp
#define check_for_jpeg    tfxdv_check_for_jpeg
#define check_for_png     tfxdv_check_for_png
#define file_size         tfxdv_file_size
#define get_unsigned_byte tfxdv_get_unsigned_byte
#define get_unsigned_pair tfxdv_get_unsigned_pair
#define mfgets            tfxdv_mfgets
#define seek_absolute     tfxdv_seek_absolute
#define seek_end          tfxdv_seek_end
#define seek_relative     tfxdv_seek_relative
#define tell_position     tfxdv_tell_position
#define work_buffer       tfxdv_work_buffer

#endif /* TF_XDV_NAMES_H */
