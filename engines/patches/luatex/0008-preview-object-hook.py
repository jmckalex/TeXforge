"""0008 -- Preview: the object hook, LuaTeX (docs/04-engine-abi.md §7.2).

What: with TF_MODE_PREVIEW, pdf_prepare_obj calls the import
tf_pdf_object(num, TF_OBJ_PLAIN, offset) just after it has set the offset
of an object that goes directly into the PDF stream (obj_offset =
pdf_offset: pdf->gone plus what is in the buffer) and before
pdf_begin_obj prints "N 0 obj".  The bytes from `offset` up to the next
call (or, for the last object of a page, up to the end of the stream at the
page hook) are object `num`.

pdf_prepare_obj, called only by pdf_begin_obj, is the one place LuaTeX sets
an object's offset, and every writer goes through pdf_begin_obj: pages,
contents, resources, annotations, destinations, forms, images, fonts (all of
font/), \\pdfextension obj, pdf.obj and pdf.immediateobj from Lua, outlines,
the page tree, the catalog.  In LuaTeX pdf_begin_dict only prints "<<", so
every object is reported as TF_OBJ_PLAIN.  Objects that would go into an
object stream are never reported; preview mode never makes one (0007).

Why: the core keeps an index over the PDF stream (docs/08 §1) and must
never parse the PDF to find where objects are.  The offset is reported
before the object's first byte is buffered, so it is exact whatever
pdf_flush does later; the host reads the bytes at the page hook (0009),
which flushes everything first.
"""

edit('luatexdir/pdf/pdfgen.c', '''
        case PDFOUT_BUF:
            obj_offset(pdf, k) = pdf_offset(pdf);''', '''
        case PDFOUT_BUF:
            obj_offset(pdf, k) = pdf_offset(pdf);
            if (tf_on(TF_MODE_PREVIEW))   /* TeXforge 0008: object k starts here */
                tf_pdf_object(k, TF_OBJ_PLAIN, (double) obj_offset(pdf, k));''')
