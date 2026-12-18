"""0011 -- Preview: the destination hook (docs/04-engine-abi.md §7.6, §7.9).

What: in preview mode, when a named destination is added to the Dests name
tree (pdf_doc_add_names, category "Dests": the `pdf:dest` special, which is
what hyperref's xetex driver places), it is reported through the import
tf_dest(name, len, page_index, x, y): the name's bytes as the document gave
them, the 0-based index of the page the destination's array names (found by
its Page object's number), and the point it shows, in scaled points from the
page's lower left corner (xdvipdfmx's coordinates are PDF points already;
the back end does not apply \\mag): for /XYZ and /FitR the left and top, for
/FitH and /FitBH x = 0 and the top, for /FitV and /FitBV the left and the
page's top, for /Fit and /FitB the page's top left corner.  A coordinate
given as null is taken as the page's left or top.  A destination given as a
dictionary is read through its /D.  Destinations naming no page of this
document are not reported.

0001 turns xdvipdfmx's check_gotos off in preview mode, so that link
annotations keep the destination names the document gave them, the names
reported here.  (With it on, xdvipdfmx renames them at the end of the
document, when it writes the name tree.)

Why: a named destination is resolved through the name tree, which is
written only at the end of the job; an internal link names a destination,
and the core resolves it to a page and a position for the preview (docs/08
§5) while the job is still running.
"""

insert_before('pdfdoc.c', '''
int
pdf_doc_add_names (const char *category,
                   const void *key, int keylen, pdf_obj *value)
{''', '''
/* ---- TeXforge 0011 ---- */

static void pdf_doc_get_mediabox (unsigned page_no, pdf_rect *mediabox);

static double
tf_dest_coord (pdf_obj *dest, int k, double dflt)
{
  pdf_obj *v = pdf_array_length(dest) > k ? pdf_get_array(dest, k) : NULL;

  return PDF_OBJ_NUMBERTYPE(v) ? pdf_number_value(v) : dflt;
}

static void
tf_dest_hook (const void *key, int keylen, pdf_obj *value)
{
  pdf_doc    *p = &pdoc;
  pdf_obj    *dest = value, *page, *type;
  const char *t;
  uint32_t    label;
  int         i, index = -1;
  double      x, y, top;
  pdf_rect    box;

  if (PDF_OBJ_DICTTYPE(dest))
    dest = pdf_lookup_dict(dest, "D");
  if (!PDF_OBJ_ARRAYTYPE(dest) || pdf_array_length(dest) < 2)
    return;
  page = pdf_get_array(dest, 0);
  if (!PDF_OBJ_INDIRECTTYPE(page))
    return;
  label = tf_pdf_obj_label(page);
  for (i = 0; i < MAXPAGES(p); i++) {
    if (p->pages.entries[i].page_ref &&
        tf_pdf_obj_label(p->pages.entries[i].page_ref) == label) {
      index = i;
      break;
    }
  }
  if (index < 0)
    return;
  pdf_doc_get_mediabox(index + 1, &box);
  top  = box.ury;
  type = pdf_get_array(dest, 1);
  t    = PDF_OBJ_NAMETYPE(type) ? pdf_name_value(type) : "";
  if (!strcmp(t, "XYZ")) {
    x = tf_dest_coord(dest, 2, box.llx);
    y = tf_dest_coord(dest, 3, top);
  } else if (!strcmp(t, "FitH") || !strcmp(t, "FitBH")) {
    x = 0.0;
    y = tf_dest_coord(dest, 2, top);
  } else if (!strcmp(t, "FitV") || !strcmp(t, "FitBV")) {
    x = tf_dest_coord(dest, 2, box.llx);
    y = top;
  } else if (!strcmp(t, "FitR")) {
    x = tf_dest_coord(dest, 2, box.llx);
    y = tf_dest_coord(dest, 5, top);
  } else {
    x = 0.0;
    y = top;
  }
  tf_dest((const char *) key, keylen, index,
          (int) floor(x * 65536.0 * 72.27 / 72.0 + 0.5),
          (int) floor(y * 65536.0 * 72.27 / 72.0 + 0.5));
}
''')

edit('pdfdoc.c', '''
  if (p->names[i].category == NULL) {
    WARN("Unknown name dictionary category \\"%s\\".", category);
    return -1;
  }''', '''
  if (p->names[i].category == NULL) {
    WARN("Unknown name dictionary category \\"%s\\".", category);
    return -1;
  }
  if (tf_xdv_preview && !strcmp(category, "Dests"))   /* TeXforge 0011 */
    tf_dest_hook(key, keylen, value);''')
