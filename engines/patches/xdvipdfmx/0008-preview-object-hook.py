"""0008 -- Preview: the object hook, and objects written before their release
(docs/04-engine-abi.md §7.2, §7.9).

What: in preview mode pdf_flush_obj calls the import
tf_pdf_object(num, kind, offset) before it prints "N G obj": `offset` is the
output's file_position, `kind` TF_OBJ_DICT for a dictionary or a stream,
TF_OBJ_PLAIN otherwise.  pdf_flush_obj is where every indirect object is
written to the file (pdf_release_obj, when the last link goes); preview mode
has no object streams (0001), which are the only other way out.

xdvipdfmx writes an indirect object when its last link is released.  Some
are kept to the end of the document (fonts, encodings, the page
dictionaries, deferred resources), so preview mode writes them earlier:
tf_pdf_write_now writes an object at once (labelling it if needed) and marks
it OBJ_TF_WRITTEN; it stays in memory, and its final release writes nothing.
Helpers for 0001, 0009 and 0010: an object's or a reference's number, the
highest number allocated, an object as PDF source (through the output_stream
redirection object streams use), and a flush of the output file.

Why: the host keeps an index over the PDF stream and never parses it to
find objects (docs/08 §1); and a page is drawable at its page hook only if
everything it refers to has been written by then.
"""

insert_after('pdfobj.c', '#include "pdfdev.h"', '''
#include "tf_xdv_lib.h"   /* TeXforge 0008 */
''')

insert_after('pdfobj.c', '''
  size_t length;
  char   buf[64];

  /*
   * Record file position
   */''', '''
  if (tf_xdv_preview && !p->output_stream)   /* TeXforge 0008: object `label` starts here */
    tf_pdf_object((int) object->label,
                  (object->type == PDF_DICT || object->type == PDF_STREAM) ? TF_OBJ_DICT : TF_OBJ_PLAIN,
                  (double) p->output.file_position);''')

edit('pdfobj.c', '''
      if (p->output.file != NULL) {
        if (!p->options.use_objstm || object->flags & OBJ_NO_OBJSTM ||''', '''
      if (p->output.file != NULL && !(object->flags & OBJ_TF_WRITTEN)) {   /* TeXforge 0008 */
        if (!p->options.use_objstm || object->flags & OBJ_NO_OBJSTM ||''')

append('pdfobj.c', '''
/* ---- TeXforge 0008 ---- */

/* Writes object now (preview mode only); its final release writes nothing. */
void
tf_pdf_write_now (pdf_obj *object)
{
  pdf_out *p = current_output();

  if (!object || (object->flags & OBJ_TF_WRITTEN) || !p->output.file)
    return;
  if (object->label == 0)
    pdf_label_obj(p, object);
  pdf_flush_obj(p, object);
  object->flags |= OBJ_TF_WRITTEN;
}

int
tf_pdf_obj_written (pdf_obj *object)
{
  return object && (object->flags & OBJ_TF_WRITTEN) ? 1 : 0;
}

uint32_t
tf_pdf_obj_label (pdf_obj *object)
{
  if (!object)
    return 0;
  if (object->type == PDF_INDIRECT)
    return ((pdf_indirect *) object->data)->label;
  return object->label;
}

uint32_t
tf_pdf_max_label (void)
{
  return current_output()->obj.next_label - 1;
}

/* The object as PDF source, NEW'd, not NUL-terminated. */
char *
tf_pdf_obj_to_text (pdf_obj *object, int *len)
{
  pdf_out *p = current_output();
  pdf_obj *saved = p->output_stream;
  pdf_obj *buf = pdf_new_stream(0);
  char    *text;

  p->output_stream = buf;
  pdf_write_obj(p, object);
  p->output_stream = saved;
  *len = (int) pdf_stream_length(buf);
  text = NEW(*len + 1, char);
  memcpy(text, pdf_stream_dataptr(buf), *len);
  text[*len] = 0;
  pdf_release_obj(buf);
  return text;
}

void
tf_pdf_out_fflush (void)
{
  pdf_out *p = current_output();

  if (p->output.file)
    fflush(p->output.file);
}
''')
