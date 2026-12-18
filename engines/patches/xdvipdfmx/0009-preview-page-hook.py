"""0009 -- Preview: each page written whole at its end, for the page hook
(docs/04-engine-abi.md §7.3, §7.9).

What: stock xdvipdfmx writes a page's contents and resources when the page
ends, but the Page dictionary, its /Annots array and the global bop/eop
streams only at the end of the document, when it builds a balanced page tree
(build_page_tree, doc_flush_page).  In preview mode tf_pdf_doc_preview_page,
called by 0001 after each page, writes them at once: the bop and eop streams
the page uses (with the newline pdf_doc_close_page_tree would add), the
annotation and bead arrays, and the Page dictionary as doc_flush_page makes
it, with /Parent the root Pages node, which gets its number now and is
written at the end.  It keeps the Page dictionary and its reference (a later
link may name the page; pdf_doc_ref_page must find the same object), marked
written by 0008.  It fills the page hook's box (the page's media box in
scaled points, \\mag 1000: the back end does not apply \\mag) and
`inherited`: the root Pages node's entries as PDF source, with the /MediaBox
pdf_doc_close_page_tree will give it.

At the end the page tree is flat in preview mode: the root's /Kids are the
pages in order; build_page_tree is not used, since the pages already name
the root as parent.

Why: the renderer draws a page from its own objects and a one-page tree it
makes itself under the parent's number (docs/08 §2); everything the page
dictionary refers to must have been written by the page hook.
"""

insert_after('pdfdoc.c', '#include "pdfdoc.h"', '''
#include "tf_xdv_lib.h"   /* TeXforge 0009 */
''')

edit('pdfdoc.c', '''
  page_tree_root = build_page_tree(p, FIRSTPAGE(p), PAGECOUNT(p), NULL);
  pdf_merge_dict (p->root.pages, page_tree_root);
  pdf_release_obj(page_tree_root);''', '''
  if (tf_xdv_preview) {   /* TeXforge 0009: the pages name the root as parent */
    tf_close_flat_page_tree(p);
  } else {
  page_tree_root = build_page_tree(p, FIRSTPAGE(p), PAGECOUNT(p), NULL);
  pdf_merge_dict (p->root.pages, page_tree_root);
  pdf_release_obj(page_tree_root);
  }''')

insert_before('pdfdoc.c', '''
static void
pdf_doc_init_page_tree (pdf_doc *p, double media_width, double media_height)
{
  /*
   * Create empty page tree.''', '''
/* ---- TeXforge 0009 ---- */

static pdf_obj *tf_pages_ref = NULL;   /* the root Pages node, numbered at the first page */

static void pdf_doc_get_mediabox (unsigned page_no, pdf_rect *mediabox);

#define TF_SP(bp) ((int32_t) floor((bp) * 65536.0 * 72.27 / 72.0 + 0.5))

static void
tf_write_global_stream (pdf_obj *stream)
{
  if (stream && !tf_pdf_obj_written(stream)) {
    pdf_add_stream(stream, "\\n", 1);
    tf_pdf_write_now(stream);
  }
}

static int
tf_copy_entry (pdf_obj *key, pdf_obj *value, void *pdata)
{
  pdf_add_dict((pdf_obj *) pdata, pdf_link_obj(key), pdf_link_obj(value));
  return 0;
}

/* The page just finished (pdf_doc_finish_page has counted it). */
int
tf_pdf_doc_preview_page (tf_page_info *info, int *parent_obj)
{
  pdf_doc  *p = &pdoc;
  pdf_page *page = &(p->pages.entries[PAGECOUNT(p) - 1]);
  pdf_obj  *contents_array, *attrs, *mediabox;
  pdf_rect  box;
  char     *text;
  int       i, len;

  if (!tf_pages_ref)
    tf_pages_ref = pdf_ref_obj(p->root.pages);

  pdf_add_dict(page->page_obj, pdf_new_name("Type"), pdf_new_name("Page"));
  pdf_add_dict(page->page_obj, pdf_new_name("Parent"), pdf_link_obj(tf_pages_ref));
  if (page->flags & USE_MY_MEDIABOX) {
    mediabox = pdf_new_array();
    pdf_add_array(mediabox, pdf_new_number(ROUND(page->cropbox.llx, 0.01)));
    pdf_add_array(mediabox, pdf_new_number(ROUND(page->cropbox.lly, 0.01)));
    pdf_add_array(mediabox, pdf_new_number(ROUND(page->cropbox.urx, 0.01)));
    pdf_add_array(mediabox, pdf_new_number(ROUND(page->cropbox.ury, 0.01)));
    pdf_add_dict(page->page_obj, pdf_new_name("MediaBox"), mediabox);
  }

  /* As doc_flush_page; the global bop and eop are those of this page's end. */
  contents_array = pdf_new_array();
  if (page->content_refs[0])
    tf_write_global_stream(p->pages.bop);
  if (page->content_refs[3])
    tf_write_global_stream(p->pages.eop);
  for (i = 0; i < 4; i++) {
    if (page->content_refs[i])
      pdf_add_array(contents_array, page->content_refs[i]);
    page->content_refs[i] = NULL;
  }
  pdf_add_dict(page->page_obj, pdf_new_name("Contents"), contents_array);
  if (page->annots) {
    pdf_add_dict(page->page_obj, pdf_new_name("Annots"), pdf_ref_obj(page->annots));
    pdf_release_obj(page->annots);
    page->annots = NULL;
  }
  if (page->beads) {
    pdf_add_dict(page->page_obj, pdf_new_name("B"), pdf_ref_obj(page->beads));
    pdf_release_obj(page->beads);
    page->beads = NULL;
  }
  tf_pdf_write_now(page->page_obj);

  pdf_doc_get_mediabox(PAGECOUNT(p), &box);
  info->box[0] = TF_SP(box.llx);
  info->box[1] = TF_SP(box.lly);
  info->box[2] = TF_SP(box.urx);
  info->box[3] = TF_SP(box.ury);
  info->mag = 1000;

  /* What the root node will carry, as pdf_doc_close_page_tree makes it. */
  attrs = pdf_new_dict();
  pdf_foreach_dict(p->root.pages, tf_copy_entry, attrs);
  mediabox = pdf_new_array();
  pdf_add_array(mediabox, pdf_new_number(ROUND(p->pages.mediabox.llx, 0.01)));
  pdf_add_array(mediabox, pdf_new_number(ROUND(p->pages.mediabox.lly, 0.01)));
  pdf_add_array(mediabox, pdf_new_number(ROUND(p->pages.mediabox.urx, 0.01)));
  pdf_add_array(mediabox, pdf_new_number(ROUND(p->pages.mediabox.ury, 0.01)));
  pdf_add_dict(attrs, pdf_new_name("MediaBox"), mediabox);
  text = tf_pdf_obj_to_text(attrs, &len);
  pdf_release_obj(attrs);
  if (len >= 4) {   /* "<<" ... ">>" */
    memmove(text, text + 2, len - 4);
    text[len - 4] = 0;
    info->inherited     = (int32_t) (intptr_t) text;
    info->inherited_len = len - 4;
  } else {
    RELEASE(text);
  }

  *parent_obj = (int) tf_pdf_obj_label(tf_pages_ref);
  return (int) tf_pdf_obj_label(page->page_ref);
}

/* pdf_doc_close_page_tree, preview mode: /Kids are the pages in order. */
static void
tf_close_flat_page_tree (pdf_doc *p)
{
  pdf_obj *kids = pdf_new_array();
  int      i;

  for (i = 0; i < PAGECOUNT(p); i++) {
    pdf_page *page = &(p->pages.entries[i]);

    if (page->page_ref)
      pdf_add_array(kids, pdf_link_obj(page->page_ref));
    if (page->annots)
      pdf_release_obj(page->annots);
    if (page->beads)
      pdf_release_obj(page->beads);
    if (page->page_obj)
      pdf_release_obj(page->page_obj);
    if (page->page_ref)
      pdf_release_obj(page->page_ref);
    page->page_obj = page->page_ref = page->annots = page->beads = NULL;
  }
  pdf_add_dict(p->root.pages, pdf_new_name("Type"),  pdf_new_name("Pages"));
  pdf_add_dict(p->root.pages, pdf_new_name("Count"), pdf_new_number((double) PAGECOUNT(p)));
  pdf_add_dict(p->root.pages, pdf_new_name("Kids"),  kids);
  if (tf_pages_ref)
    pdf_release_obj(tf_pages_ref);
  tf_pages_ref = NULL;
}
''')
