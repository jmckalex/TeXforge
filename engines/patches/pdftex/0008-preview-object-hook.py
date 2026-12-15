"""0008 -- Preview: the object hook (docs/04-engine-abi.md §7.2).

What: with TF_MODE_PREVIEW, pdf_begin_obj and pdf_begin_dict call the import
tf_pdf_object(num, kind, offset) just after pdf_os_prepare_obj has set the
object's offset (obj_offset, pdf_gone + pdf_ptr) and before "N 0 obj" is
printed.  `kind` is TF_OBJ_PLAIN for pdf_begin_obj and TF_OBJ_DICT for
pdf_begin_dict.  The bytes from `offset` up to the next call (or, for the
last object of a page, up to the end of the stream at the page hook) are
object `num`.

These two procedures are the only places an object's offset is set outside
object streams, which preview mode does not use (0007): every writer goes
through them -- the WEB half (pages, contents, resources, annotations,
destinations, \\pdfobj, outlines, the page tree, the catalog) and the C half
(writefont.c, writeenc.c, writet1.c, writet3.c, writettf.c, writeimg.c and
the image writers, tounicode.c), which call pdfbeginobj/pdfbegindict.

Why: the core keeps an index over the PDF stream (docs/08 §1) and must
never parse the PDF to find where objects are.  The offset is reported
before the object's first byte is even buffered, so it is exact whatever
pdf_flush does later; the host reads the bytes at the page hook (0009),
which flushes everything first.
"""

expect_pool(1081, ' 0 obj')

for proc, kind in (('pdfbeginobj', 'TF_OBJ_PLAIN'), ('pdfbegindict', 'TF_OBJ_DICT')):
    insert_after('pdftex0.c', f'''
z{proc} ( integer i , integer pdfoslevel )
{{
  {proc}_regmem
  checkpdfversion () ;
  pdfosprepareobj ( i , pdfoslevel ) ;''', f'''
  if ( TF_PREVIEW && ! pdfosmode )   /* TeXforge 0008: object i starts here */
  tf_pdf_object ( i , {kind} , (double) objtab [i ].int2 ) ;''')
