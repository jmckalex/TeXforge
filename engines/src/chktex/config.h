/*
 * config.h for ChkTeX 1.7.9 compiled to WebAssembly with Emscripten (engines/scripts/build-chktex.sh).
 *
 * Written by hand in place of the one ChkTeX's `configure` would make: the build runs no script
 * from the downloaded source. The values are what configure finds for Emscripten's libc (musl);
 * the regular expressions of user warnings are POSIX ERE (musl's regcomp), as in TeX Live's build
 * (HAVE_POSIX_ERE 1, HAVE_PCRE 0); no termcap (the inverse-video cookies are never printed: the
 * output format TeXforge asks for has no %i).
 *
 * Not TeX Live's build: no kpathsea, so the global chktexrc is SYSCONFDIR/chktexrc (the compiler
 * defines SYSCONFDIR as "/chktex", where the module's runner puts the chktexrc made from the same
 * source), and `\input` files are never searched for (TeXforge runs with -I0).
 */
#define HAVE_ACCESS 1
#define HAVE_CLOSEDIR 1
#define HAVE_DECL_STPCPY 1
#define HAVE_DIRENT_H 1
#define HAVE_FILENO 1
#define HAVE_INTTYPES_H 1
#define HAVE_ISATTY 1
#define HAVE_LIMITS_H 1
#define HAVE_OPENDIR 1
#define HAVE_PCRE 0
#define HAVE_POSIX_ERE 1
#define HAVE_READDIR 1
#define HAVE_STAT 1
#define HAVE_STDARG_H 1
#define HAVE_STDINT_H 1
#define HAVE_STDIO_H 1
#define HAVE_STDLIB_H 1
#define HAVE_STRCASECMP 1
#define HAVE_STRDUP 1
#define HAVE_STRINGS_H 1
#define HAVE_STRING_H 1
#define HAVE_STRTOL 1
#define HAVE_SYS_STAT_H 1
#define HAVE_SYS_TYPES_H 1
#define HAVE_UNISTD_H 1
#define HAVE_VPRINTF 1
#define PACKAGE_BUGREPORT "bug-chktex@nongnu.org"
#define PACKAGE_NAME "ChkTeX"
#define PACKAGE_STRING "ChkTeX 1.7.9"
#define PACKAGE_TARNAME "chktex"
#define PACKAGE_URL "https://www.nongnu.org/chktex/"
#define PACKAGE_VERSION "1.7.9"
#define STDC_HEADERS 1
