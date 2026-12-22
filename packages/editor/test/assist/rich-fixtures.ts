/**
 * Formatted text as programs put it on the clipboard, for the tests of Paste as LaTeX
 * (paste-rich.test.ts) and the typesetting test (core/test/integration/paste-rich.test.ts). Made-up
 * text throughout. Word's for the Mac and the two Cocoa ones are the programs' own output for
 * documents written for these tests (the paths in Word's links made general); the others are
 * written by hand after the structure each program uses.
 */

/**
 * Word for the Mac (16.x), the clipboard's `public.html`: Office namespaces; `<link rel=File-List>`
 * to the clipboard's folder; `<![if !supportAnnotations]>` round a script and a style for
 * comments; a `<style>` inside an HTML comment with the class rules (Word's Quote style italic,
 * `vertical-align:super` on the note references, an insertion underlined) and `@list` levels;
 * a second `<style>` inside `<!--[if gte mso 10]>`; `<!--StartFragment-->`; unquoted attributes;
 * text broken across lines anywhere; headings `<h1>`/`<h2>` with `<o:p>`; a footnote and an endnote
 * (`mso-footnote-id`, `mso-endnote-id`) with their marks in `<![if !supportFootnotes]>`; links;
 * real `<ul>`/`<ol>` with the nested list directly inside the list; a Quote paragraph; a table
 * with bold headers; a comment (its anchor in `<![if !supportAnnotations]>`, its text in
 * `mso-element:comment-list`); a tracked insertion and deletion; the notes in
 * `mso-element:footnote-list` and `endnote-list` blocks.
 */
export const WORD_MAC = `<html xmlns:o="urn:schemas-microsoft-com:office:office"
xmlns:w="urn:schemas-microsoft-com:office:word"
xmlns:m="http://schemas.microsoft.com/office/2004/12/omml"
xmlns="http://www.w3.org/TR/REC-html40">

<head>
<meta http-equiv=Content-Type content="text/html; charset=utf-8">
<meta name=ProgId content=Word.Document>
<meta name=Generator content="Microsoft Word 15">
<meta name=Originator content="Microsoft Word 15">
<link rel=File-List
href="file:////Users/someone/Library/Group%20Containers/UBF8T346G9.Office/TemporaryItems/msowordhtmlclip/clip_filelist.xml">
<!--[if gte mso 9]><xml>
 <o:OfficeDocumentSettings>
  <o:AllowPNG/>
 </o:OfficeDocumentSettings>
</xml><![endif]-->
<![if !supportAnnotations]>
<style id="dynCom" type="text/css"><!-- --></style>
<script language="JavaScript"><!--
function msoCommentShow(anchor_id, com_id)
{
	if(msoBrowserCheck()) 
		{
		c = document.all(com_id);
		a = document.all(anchor_id);
		if (null != c && null == c.length && null != a && null == a.length)
			{
			var cw = c.offsetWidth;
			var ch = c.offsetHeight;
			var aw = a.offsetWidth;
			var ah = a.offsetHeight;
			var x  = a.offsetLeft;
			var y  = a.offsetTop;
			var el = a;
			while (el.tagName != "BODY") 
				{
				el = el.offsetParent;
				x = x + el.offsetLeft;
				y = y + el.offsetTop;
				}
			var bw = document.body.clientWidth;
			var bh = document.body.clientHeight;
			var bsl = document.body.scrollLeft;
			var bst = document.body.scrollTop;
			if (x + cw + ah / 2 > bw + bsl && x + aw - ah / 2 - cw >= bsl ) 
				{ c.style.left = x + aw - ah / 2 - cw; }
			else 
				{ c.style.left = x + ah / 2; }
			if (y + ch + ah / 2 > bh + bst && y + ah / 2 - ch >= bst ) 
				{ c.style.top = y + ah / 2 - ch; }
			else 
				{ c.style.top = y + ah / 2; }
			c.style.visibility = "visible";
}	}	}
function msoCommentHide(com_id) 
{
	if(msoBrowserCheck())
		{
		c = document.all(com_id);
		if (null != c && null == c.length)
		{
		c.style.visibility = "hidden";
		c.style.left = -1000;
		c.style.top = -1000;
		} } 
}
function msoBrowserCheck()
{
	ms = navigator.appVersion.indexOf("MSIE");
	vers = navigator.appVersion.substring(ms + 5, ms + 6);
	ie4 = (ms > 0) && (parseInt(vers) >= 4);
	return ie4;
}
if (msoBrowserCheck())
{
	document.styleSheets.dynCom.addRule(".msocomanchor","background: infobackground");
	document.styleSheets.dynCom.addRule(".msocomoff","display: none");
	document.styleSheets.dynCom.addRule(".msocomtxt","visibility: hidden");
	document.styleSheets.dynCom.addRule(".msocomtxt","position: absolute");
	document.styleSheets.dynCom.addRule(".msocomtxt","top: -1000");
	document.styleSheets.dynCom.addRule(".msocomtxt","left: -1000");
	document.styleSheets.dynCom.addRule(".msocomtxt","width: 33%");
	document.styleSheets.dynCom.addRule(".msocomtxt","background: infobackground");
	document.styleSheets.dynCom.addRule(".msocomtxt","color: infotext");
	document.styleSheets.dynCom.addRule(".msocomtxt","border-top: 1pt solid threedlightshadow");
	document.styleSheets.dynCom.addRule(".msocomtxt","border-right: 2pt solid threedshadow");
	document.styleSheets.dynCom.addRule(".msocomtxt","border-bottom: 2pt solid threedshadow");
	document.styleSheets.dynCom.addRule(".msocomtxt","border-left: 1pt solid threedlightshadow");
	document.styleSheets.dynCom.addRule(".msocomtxt","padding: 3pt 3pt 3pt 3pt");
	document.styleSheets.dynCom.addRule(".msocomtxt","z-index: 100");
}
// --></script>
<![endif]>
<style>
<!--
 /* Style Definitions */
 p.MsoNormal, li.MsoNormal, div.MsoNormal
	{mso-style-unhide:no;
	mso-style-qformat:yes;
	mso-style-parent:"";
	margin-top:0cm;
	margin-right:0cm;
	margin-bottom:8.0pt;
	margin-left:0cm;
	line-height:115%;
	mso-pagination:widow-orphan;
	font-size:12.0pt;
	font-family:"Aptos",sans-serif;
	mso-ascii-font-family:Aptos;
	mso-ascii-theme-font:minor-latin;
	mso-fareast-font-family:Aptos;
	mso-fareast-theme-font:minor-latin;
	mso-hansi-font-family:Aptos;
	mso-hansi-theme-font:minor-latin;
	mso-bidi-font-family:"Times New Roman";
	mso-bidi-theme-font:minor-bidi;
	mso-font-kerning:1.0pt;
	mso-ligatures:standardcontextual;
	mso-fareast-language:EN-US;}
h1
	{mso-style-priority:99;
	mso-style-unhide:no;
	mso-style-qformat:yes;
	mso-style-link:"Heading 1 Char";
	mso-style-next:Normal;
	margin-top:18.0pt;
	margin-right:0cm;
	margin-bottom:4.0pt;
	margin-left:0cm;
	line-height:115%;
	mso-pagination:widow-orphan lines-together;
	page-break-after:avoid;
	mso-outline-level:1;
	font-size:20.0pt;
	font-family:"Aptos Display",sans-serif;
	mso-ascii-font-family:"Aptos Display";
	mso-ascii-theme-font:major-latin;
	mso-fareast-font-family:"DengXian Light";
	mso-fareast-theme-font:major-fareast;
	mso-hansi-font-family:"Aptos Display";
	mso-hansi-theme-font:major-latin;
	mso-bidi-font-family:"Times New Roman";
	mso-bidi-theme-font:major-bidi;
	color:#0F4761;
	mso-themecolor:accent1;
	mso-themeshade:191;
	mso-font-kerning:1.0pt;
	mso-ligatures:standardcontextual;
	mso-fareast-language:EN-US;
	font-weight:normal;}
h2
	{mso-style-priority:99;
	mso-style-qformat:yes;
	mso-style-link:"Heading 2 Char";
	mso-style-next:Normal;
	margin-top:8.0pt;
	margin-right:0cm;
	margin-bottom:4.0pt;
	margin-left:0cm;
	line-height:115%;
	mso-pagination:widow-orphan lines-together;
	page-break-after:avoid;
	mso-outline-level:2;
	font-size:16.0pt;
	font-family:"Aptos Display",sans-serif;
	mso-ascii-font-family:"Aptos Display";
	mso-ascii-theme-font:major-latin;
	mso-fareast-font-family:"DengXian Light";
	mso-fareast-theme-font:major-fareast;
	mso-hansi-font-family:"Aptos Display";
	mso-hansi-theme-font:major-latin;
	mso-bidi-font-family:"Times New Roman";
	mso-bidi-theme-font:major-bidi;
	color:#0F4761;
	mso-themecolor:accent1;
	mso-themeshade:191;
	mso-font-kerning:1.0pt;
	mso-ligatures:standardcontextual;
	mso-fareast-language:EN-US;
	font-weight:normal;}
span.MsoFootnoteReference
	{mso-style-priority:99;
	mso-style-unhide:no;
	vertical-align:super;}
span.MsoCommentReference
	{mso-style-noshow:yes;
	mso-style-priority:99;
	mso-ansi-font-size:8.0pt;
	mso-bidi-font-size:8.0pt;}
span.MsoEndnoteReference
	{mso-style-priority:99;
	mso-style-unhide:no;
	vertical-align:super;}
p.MsoQuote, li.MsoQuote, div.MsoQuote
	{mso-style-priority:99;
	mso-style-unhide:no;
	mso-style-qformat:yes;
	mso-style-link:"Quote Char";
	mso-style-next:Normal;
	margin-top:8.0pt;
	margin-right:0cm;
	margin-bottom:8.0pt;
	margin-left:0cm;
	text-align:center;
	line-height:115%;
	mso-pagination:widow-orphan;
	font-size:12.0pt;
	font-family:"Aptos",sans-serif;
	mso-ascii-font-family:Aptos;
	mso-ascii-theme-font:minor-latin;
	mso-fareast-font-family:Aptos;
	mso-fareast-theme-font:minor-latin;
	mso-hansi-font-family:Aptos;
	mso-hansi-theme-font:minor-latin;
	mso-bidi-font-family:"Times New Roman";
	mso-bidi-theme-font:minor-bidi;
	color:#404040;
	mso-themecolor:text1;
	mso-themetint:191;
	mso-font-kerning:1.0pt;
	mso-ligatures:standardcontextual;
	mso-fareast-language:EN-US;
	font-style:italic;}
span.QuoteChar
	{mso-style-name:"Quote Char";
	mso-style-priority:99;
	mso-style-unhide:no;
	mso-style-locked:yes;
	mso-style-link:Quote;
	color:#404040;
	mso-themecolor:text1;
	mso-themetint:191;
	font-style:italic;}
span.msoIns
	{mso-style-type:export-only;
	mso-style-name:"";
	text-decoration:underline;
	text-underline:single;
	color:teal;}
span.msoDel
	{mso-style-type:export-only;
	mso-style-name:"";
	text-decoration:line-through;
	color:red;}
@list l0
	{mso-list-id:1001;
	mso-list-type:hybrid;
	mso-list-template-ids:-1 101 102 -1 -1 -1 -1 -1 -1 -1;}
@list l0:level1
	{mso-level-number-format:bullet;
	mso-level-text:;
	mso-level-tab-stop:none;
	mso-level-number-position:left;
	text-indent:-18.0pt;
	mso-ascii-font-family:Symbol;
	mso-hansi-font-family:Symbol;
	mso-bidi-font-family:Symbol;}
@list l0:level2
	{mso-level-number-format:bullet;
	mso-level-text:o;
	mso-level-tab-stop:none;
	mso-level-number-position:left;
	text-indent:-18.0pt;
	mso-ascii-font-family:"Courier New";
	mso-hansi-font-family:"Courier New";
	mso-bidi-font-family:"Courier New";}
@list l1
	{mso-list-id:1002;
	mso-list-type:hybrid;
	mso-list-template-ids:-1 201 202 -1 -1 -1 -1 -1 -1 -1;}
@list l1:level1
	{mso-level-tab-stop:none;
	mso-level-number-position:left;
	text-indent:-18.0pt;}
@list l1:level2
	{mso-level-number-format:alpha-lower;
	mso-level-tab-stop:none;
	mso-level-number-position:left;
	text-indent:-18.0pt;}
-->
</style>
<!--[if gte mso 10]>
<style>
 /* Style Definitions */
 table.MsoNormalTable
	{mso-style-name:"Table Normal";
	mso-tstyle-rowband-size:0;
	mso-tstyle-colband-size:0;
	mso-style-noshow:yes;
	mso-style-priority:99;
	mso-style-parent:"";
	mso-padding-alt:0cm 5.4pt 0cm 5.4pt;
	mso-para-margin-top:0cm;
	mso-para-margin-right:0cm;
	mso-para-margin-bottom:8.0pt;
	mso-para-margin-left:0cm;
	line-height:115%;
	mso-pagination:widow-orphan;
	font-size:12.0pt;
	font-family:"Aptos",sans-serif;
	mso-ascii-font-family:Aptos;
	mso-ascii-theme-font:minor-latin;
	mso-hansi-font-family:Aptos;
	mso-hansi-theme-font:minor-latin;
	mso-font-kerning:1.0pt;
	mso-ligatures:standardcontextual;
	mso-fareast-language:EN-US;}
</style>
<![endif]-->
</head>

<body lang=EN-GB style='tab-interval:36.0pt;word-wrap:break-word'>
<!--StartFragment-->

<h1>Introduction<o:p></o:p></h1>

<p class=MsoNormal>The “Draft” paper’s claim — that conventions are <i>arbitrary</i>
– needs <b>strong</b> support, <b><i>both</i></b>, an <u>underlined</u> word, <span
style='font-variant:small-caps'>Small Caps</span>, E = mc<sup>2</sup> and H<sub>2</sub>O.<a
style='mso-footnote-id:ftn1' href="#_ftn1" name="_ftnref1" title=""><span
class=MsoFootnoteReference><span style='mso-special-character:footnote'><![if !supportFootnotes]><span
class=MsoFootnoteReference><span style='font-size:12.0pt;line-height:115%;
font-family:"Aptos",sans-serif;mso-ascii-theme-font:minor-latin;mso-fareast-font-family:
Aptos;mso-fareast-theme-font:minor-latin;mso-hansi-theme-font:minor-latin;
mso-bidi-font-family:"Times New Roman";mso-bidi-theme-font:minor-bidi;
mso-ansi-language:EN-GB;mso-fareast-language:EN-US;mso-bidi-language:AR-SA'>[1]</span></span><![endif]></span></span></a>
Costs 5% &amp; $10 #1 under_score {braces} ~tilde ^caret \\backslash… and
10&nbsp;km.<a style='mso-endnote-id:edn1' href="#_edn1" name="_ednref1" title=""><span
class=MsoEndnoteReference><span style='mso-special-character:footnote'><![if !supportFootnotes]><span
class=MsoEndnoteReference><span style='font-size:12.0pt;line-height:115%;
font-family:"Aptos",sans-serif;mso-ascii-theme-font:minor-latin;mso-fareast-font-family:
Aptos;mso-fareast-theme-font:minor-latin;mso-hansi-theme-font:minor-latin;
mso-bidi-font-family:"Times New Roman";mso-bidi-theme-font:minor-bidi;
mso-ansi-language:EN-GB;mso-fareast-language:EN-US;mso-bidi-language:AR-SA'>[i]</span></span><![endif]></span></span></a><o:p></o:p></p>

<p class=MsoNormal>See the <a href="https://example.org/a_b?x=1&amp;y=2"><span
style='color:windowtext'>project page</span></a> and <a
href="https://example.org/raw"><span style='color:windowtext'>https://example.org/raw</span></a>.<o:p></o:p></p>

<h2>Method<o:p></o:p></h2>

<ul style='margin-top:0cm' type=disc>
 <li class=MsoNormal style='margin-bottom:0cm;line-height:normal;mso-list:l0 level1 lfo1;
     mso-layout-grid-align:none;text-autospace:none'>First item<o:p></o:p></li>
 <li class=MsoNormal style='margin-bottom:0cm;line-height:normal;mso-list:l0 level1 lfo1;
     mso-layout-grid-align:none;text-autospace:none'>Second item with <i>emphasis</i><o:p></o:p></li>
 <ul style='margin-top:0cm' type=circle>
  <li class=MsoNormal style='margin-bottom:0cm;line-height:normal;mso-list:
      l0 level2 lfo1;mso-layout-grid-align:none;text-autospace:none'>Nested
      item<o:p></o:p></li>
 </ul>
</ul>

<ol style='margin-top:0cm' start=1 type=1>
 <li class=MsoNormal style='margin-bottom:0cm;line-height:normal;mso-list:l1 level1 lfo2;
     mso-layout-grid-align:none;text-autospace:none'>Numbered one<o:p></o:p></li>
 <li class=MsoNormal style='margin-bottom:0cm;line-height:normal;mso-list:l1 level1 lfo2;
     mso-layout-grid-align:none;text-autospace:none'>Numbered two<o:p></o:p></li>
</ol>

<p class=MsoQuote>A quoted passage set apart.<o:p></o:p></p>

<table class=MsoNormalTable border=0 cellspacing=0 cellpadding=0
 style='border-collapse:collapse;mso-table-layout-alt:fixed;mso-padding-alt:
 0cm 5.4pt 0cm 5.4pt'>
 <tr style='mso-yfti-irow:0;mso-yfti-firstrow:yes'>
  <td width=167 valign=top style='width:125.0pt;padding:0cm 5.4pt 0cm 5.4pt'>
  <p class=MsoNormal><b>Site</b><o:p></o:p></p>
  </td>
  <td width=167 valign=top style='width:125.0pt;padding:0cm 5.4pt 0cm 5.4pt'>
  <p class=MsoNormal><b>Count</b><o:p></o:p></p>
  </td>
 </tr>
 <tr style='mso-yfti-irow:1'>
  <td width=167 valign=top style='width:125.0pt;padding:0cm 5.4pt 0cm 5.4pt'>
  <p class=MsoNormal>North<o:p></o:p></p>
  </td>
  <td width=167 valign=top style='width:125.0pt;padding:0cm 5.4pt 0cm 5.4pt'>
  <p class=MsoNormal>12<o:p></o:p></p>
  </td>
 </tr>
 <tr style='mso-yfti-irow:2;mso-yfti-lastrow:yes'>
  <td width=167 valign=top style='width:125.0pt;padding:0cm 5.4pt 0cm 5.4pt'>
  <p class=MsoNormal>South<o:p></o:p></p>
  </td>
  <td width=167 valign=top style='width:125.0pt;padding:0cm 5.4pt 0cm 5.4pt'>
  <p class=MsoNormal>7<o:p></o:p></p>
  </td>
 </tr>
</table>

<p class=MsoNormal>Some <a style='mso-comment-reference:JE_1'>commented words</a><span
class=MsoCommentReference><span style='mso-ansi-font-size:12.0pt;mso-bidi-font-size:
12.0pt;line-height:115%'><![if !supportAnnotations]><a class=msocomanchor
id="_anchor_1" onmouseover="msoCommentShow('_anchor_1','_com_1')"
onmouseout="msoCommentHide('_com_1')" href="#_msocom_1" language=JavaScript
name="_msoanchor_1">[JE1]</a><![endif]><span style='mso-special-character:comment'>&nbsp;</span></span></span>
with <span class=msoIns><ins cite="mailto:Jo%20Example">inserted </ins></span><span
class=msoDel><del cite="mailto:Jo%20Example">deleted </del></span>text, and
x^2+1 here.<o:p></o:p></p>

<p class=MsoNormal>Last line.<o:p></o:p></p>

<p class=MsoNormal><o:p>&nbsp;</o:p></p>

<div style='mso-element:footnote-list'><![if !supportFootnotes]><br clear=all>

<hr align=left size=1 width="33%">

<![endif]>

<div style='mso-element:footnote' id=ftn1>

<p class=MsoFootnoteText><a style='mso-footnote-id:ftn1' href="#_ftnref1"
name="_ftn1" title=""><span class=MsoFootnoteReference><span style='mso-special-character:
footnote'><![if !supportFootnotes]><span class=MsoFootnoteReference><span
style='font-size:10.0pt;line-height:115%;font-family:"Times New Roman",serif;
mso-fareast-font-family:Aptos;mso-fareast-theme-font:minor-latin;mso-font-kerning:
0pt;mso-ansi-language:EN-GB;mso-fareast-language:EN-US;mso-bidi-language:AR-SA'>[1]</span></span><![endif]></span></span></a>
A footnote with <i>emphasis</i> and a 50% share &amp; more.<o:p></o:p></p>

</div>

</div>

<div style='mso-element:endnote-list'><![if !supportEndnotes]><br clear=all>

<hr align=left size=1 width="33%">

<![endif]>

<div style='mso-element:endnote' id=edn1>

<p class=MsoEndnoteText><a style='mso-endnote-id:edn1' href="#_ednref1"
name="_edn1" title=""><span class=MsoEndnoteReference><span style='mso-special-character:
footnote'><![if !supportFootnotes]><span class=MsoEndnoteReference><span
style='font-size:10.0pt;line-height:115%;font-family:"Times New Roman",serif;
mso-fareast-font-family:Aptos;mso-fareast-theme-font:minor-latin;mso-font-kerning:
0pt;mso-ansi-language:EN-GB;mso-fareast-language:EN-US;mso-bidi-language:AR-SA'>[i]</span></span><![endif]></span></span></a>
An endnote.<o:p></o:p></p>

</div>

</div>

<div style='mso-element:comment-list'><![if !supportAnnotations]>

<hr class=msocomoff align=left size=1 width="33%">

<![endif]>

<div style='mso-element:comment'><![if !supportAnnotations]>

<div id="_com_1" class=msocomtxt language=JavaScript
onmouseover="msoCommentShow('_anchor_1','_com_1')"
onmouseout="msoCommentHide('_com_1')"><![endif]><span style='mso-comment-author:
"Jo Example"'><![if !supportAnnotations]><a name="_msocom_1"></a><![endif]></span>

<p class=MsoCommentText><span class=MsoCommentReference><span style='font-size:
8.0pt'><span style='mso-special-character:comment'>&nbsp;<![if !supportAnnotations]><a
href="#_msoanchor_1" class=msocomoff>[JE1]</a><![endif]></span></span></span>A
comment.<o:p></o:p></p>

<![if !supportAnnotations]></div>

<![endif]></div>

</div>

<!--EndFragment-->
</body>

</html>
`;

/**
 * TextEdit (or Pages) RTF, as macOS hands it to a paste that wants HTML (Cocoa HTML Writer; the
 * same as `textutil -convert html`): a document `<style>` with class rules (`span.s1` underlined,
 * `span.s2` a link's colour), `<i>`, `<b>`, `<sup>`, `<sub>`, empty paragraphs as `<p><br></p>`,
 * a narrow no-break space as itself, lists with the nested list directly inside the list.
 */
export const APPLE_TEXTEDIT = `<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01//EN" "http://www.w3.org/TR/html4/strict.dtd">
<html>
<head>
  <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
  <meta http-equiv="Content-Style-Type" content="text/css">
  <title></title>
  <meta name="Generator" content="Cocoa HTML Writer">
  <meta name="CocoaVersion" content="2575.7">
  <style type="text/css">
    p.p1 {margin: 0.0px 0.0px 0.0px 0.0px; font: 12.0px Helvetica}
    p.p2 {margin: 0.0px 0.0px 0.0px 0.0px; font: 12.0px Helvetica; min-height: 14.0px}
    li.li1 {margin: 0.0px 0.0px 0.0px 0.0px; font: 12.0px Helvetica}
    span.s1 {text-decoration: underline}
    span.s2 {text-decoration: underline ; color: #0000ef}
    ol.ol1 {list-style-type: decimal}
    ul.ul1 {list-style-type: disc}
    ul.ul2 {list-style-type: circle}
  </style>
</head>
<body>
<p class="p1">The “Draft” paper’s main claim — that conventions are <i>arbitrary</i> – needs <b>strong</b> support, <b><i>both</i></b>, and <span class="s1">underlined</span> words. E = mc<sup>2</sup> and H<sub>2</sub>O. Costs 5% &amp; $10 #1 under_score braces ~tilde ^caret \\backslash…</p>
<p class="p2"><br></p>
<p class="p1">A second paragraph with a <a href="https://example.org/paper?id=7&amp;x=1"><span class="s2">link</span></a> and two<span class="Apple-converted-space">  </span>spaces here, café naïve – done.</p>
<ul class="ul1">
  <li class="li1">First item</li>
  <li class="li1">Second item with <i>emphasis</i><i></i></li>
  <ul class="ul2">
    <li class="li1">Nested item</li>
  </ul>
</ul>
<ol class="ol1">
  <li class="li1">Numbered one</li>
  <li class="li1">Numbered two</li>
</ol>
<p class="p1">Last line.</p>
</body>
</html>
`;

/**
 * Word's RTF (of the WORD_MAC document) through Cocoa: what a paste of Word's copy gives in an
 * app that reads RTF, and a document saved by Word and opened in TextEdit or Pages. Headings and
 * the quotation are only fonts, the notes and the comment are gone, the tracked deletion is text,
 * each list item starts with its marker and a tab (`•<span class="Apple-tab-span">`), and the
 * numbered list is a list inside an empty list.
 */
export const APPLE_FROM_WORD = `<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01//EN" "http://www.w3.org/TR/html4/strict.dtd">
<html>
<head>
  <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
  <meta http-equiv="Content-Style-Type" content="text/css">
  <title></title>
  <meta name="Generator" content="Cocoa HTML Writer">
  <meta name="CocoaVersion" content="2575.7">
  <style type="text/css">
    p.p1 {margin: 18.0px 0.0px 4.0px 0.0px; font: 20.0px Helvetica; color: #0f4761}
    p.p2 {margin: 0.0px 0.0px 8.0px 0.0px; font: 12.0px Helvetica}
    p.p3 {margin: 8.0px 0.0px 4.0px 0.0px; font: 16.0px Helvetica; color: #0f4761}
    p.p5 {margin: 8.0px 0.0px 8.0px 0.0px; text-align: center; font: 12.0px Helvetica; color: #404040}
    p.p6 {margin: 0.0px 0.0px 8.0px 0.0px; font: 12.0px Helvetica; min-height: 14.0px}
    li.li4 {margin: 0.0px 0.0px 0.0px 0.0px; font: 12.0px Helvetica}
    span.s1 {text-decoration: underline}
    span.s2 {font: 12.0px Symbol}
    span.s3 {font: 12.0px 'Courier New'}
    span.Apple-tab-span {white-space:pre}
    table.t1 {border-collapse: collapse}
    td.td1 {width: 125.0px; border-style: solid; border-width: 1.0px 1.0px 1.0px 1.0px; border-color: #bfbfbf #bfbfbf #bfbfbf #bfbfbf; padding: 0.0px 5.0px 0.0px 5.0px}
    ol.ol1 {list-style-type: decimal}
    ol.ol2 {list-style-type: lower-alpha}
    ul.ul1 {list-style-type: disc}
  </style>
</head>
<body>
<p class="p1">Introduction</p>
<p class="p2">The “Draft” paper’s claim — that conventions are <i>arbitrary</i> – needs <b>strong</b> support, <b><i>both</i></b>, an <span class="s1">underlined</span> word, Small Caps, E = mc<sup>2</sup> and H<sub>2</sub>O. Costs 5% &amp; $10 #1 under_score {braces} ~tilde ^caret \\backslash… and 10 km.</p>
<p class="p2">See the <a href="https://example.org/a_b?x=1&amp;y=2"><span class="s1">project page</span></a> and <a href="https://example.org/raw"><span class="s1">https://example.org/raw</span></a>.</p>
<p class="p3">Method</p>
<ul class="ul1">
  <li class="li4"><span class="s2">•<span class="Apple-tab-span">	</span></span>First item</li>
  <li class="li4"><span class="s2">•<span class="Apple-tab-span">	</span></span>Second item with <i>emphasis</i><i></i></li>
  <ul class="ul1">
    <li class="li4"><span class="s3">o<span class="Apple-tab-span">	</span></span>Nested item</li>
  </ul>
</ul>
<ol class="ol1">
  <ol class="ol2">
    <li class="li4">1.<span class="Apple-tab-span">	</span>Numbered one</li>
    <li class="li4">2.<span class="Apple-tab-span">	</span>Numbered two</li>
  </ol>
</ol>
<p class="p5"><i>A quoted passage set apart.</i></p>
<table cellspacing="0" cellpadding="0" class="t1">
  <tbody>
    <tr>
      <td valign="top" class="td1">
        <p class="p2"><b>Site</b><b></b></p>
      </td>
      <td valign="top" class="td1">
        <p class="p2"><b>Count</b><b></b></p>
      </td>
    </tr>
    <tr>
      <td valign="top" class="td1">
        <p class="p2">North</p>
      </td>
      <td valign="top" class="td1">
        <p class="p2">12</p>
      </td>
    </tr>
    <tr>
      <td valign="top" class="td1">
        <p class="p2">South</p>
      </td>
      <td valign="top" class="td1">
        <p class="p2">7</p>
      </td>
    </tr>
  </tbody>
</table>
<p class="p2">Some commented words with inserted deleted text, and x^2+1 here.</p>
<p class="p2">Last line.</p>
<p class="p6"><br></p>
</body>
</html>
`;

/** Google Docs' run style: every `<span>` carries the whole look. */
const gd = (look = ''): string =>
  `font-size:11pt;font-family:Arial,sans-serif;color:#000000;background-color:transparent;font-weight:400;font-style:normal;font-variant:normal;text-decoration:none;vertical-align:baseline;white-space:pre;white-space:pre-wrap;${look}`;
const P = 'dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;"';

/**
 * Google Docs (Chrome): everything inside `<b style="font-weight:normal;" id="docs-internal-guid-…">`,
 * which is not bold; every run a `<span>` with its look in full (`font-weight:700`,
 * `font-style:italic`, `text-decoration:underline`, `vertical-align:super` and `sub`, a later
 * declaration winning); headings with `font-weight:400` runs; `<br>` for an empty paragraph;
 * lists of `<li aria-level>` holding a `<p role="presentation">`, the nested list directly inside
 * the list; links (one through Google's redirect); a table in a `<div>` with a `<colgroup>`; a
 * footnote as Docs exports it (a reference `<sup><a href="#ftnt1" id="ftnt_ref1">` and the note
 * after an `<hr>`).
 */
export const GOOGLE_DOCS =
  `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-5c1e2f3a-7fff-4d2b-9a6e-0b1c2d3e4f50">` +
  `<h1 dir="ltr" style="line-height:1.38;margin-top:20pt;margin-bottom:6pt;"><span style="${gd('font-size:20pt;')}">Field notes</span></h1>` +
  `<p ${P}><span style="${gd()}">Plain, </span><span style="${gd('font-weight:700;')}">bold</span><span style="${gd()}">, </span>` +
  `<span style="${gd('font-style:italic;')}">italic</span><span style="${gd()}">, </span><span style="${gd('font-weight:700;font-style:italic;')}">both</span>` +
  `<span style="${gd()}">, </span><span style="${gd('text-decoration:underline;-webkit-text-decoration-skip:none;text-decoration-skip-ink:none;')}">underlined</span>` +
  `<span style="${gd()}">, x</span><span style="${gd('font-size:0.6em;vertical-align:super;')}">2</span><span style="${gd()}"> and CO</span>` +
  `<span style="${gd('font-size:0.6em;vertical-align:sub;')}">2</span><span style="${gd()}">. “Quoted” — said they… 3–4 times</span>` +
  `<sup><a href="#ftnt1" id="ftnt_ref1">[1]</a></sup><span style="${gd()}">.</span></p><br>` +
  `<p ${P}><span style="${gd()}">See the </span><a href="https://example.com/survey?id=3&amp;page=2" style="text-decoration:none;">` +
  `<span style="${gd('color:#1155cc;text-decoration:underline;-webkit-text-decoration-skip:none;text-decoration-skip-ink:none;')}">survey page</span></a>` +
  `<span style="${gd()}"> and the </span><a href="https://www.google.com/url?q=https://example.com/data%23table&amp;sa=D&amp;source=editors&amp;ust=1700000000000000&amp;usg=AOvVaw0abcdefghijklmnopqrstu" style="text-decoration:none;">` +
  `<span style="${gd('color:#1155cc;text-decoration:underline;')}">data</span></a><span style="${gd()}">.</span></p>` +
  `<h2 dir="ltr" style="line-height:1.38;margin-top:18pt;margin-bottom:6pt;"><span style="${gd('font-size:16pt;')}">Sites</span></h2>` +
  `<ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;">` +
  `<li dir="ltr" style="list-style-type:disc;${gd()}" aria-level="1"><p ${P} role="presentation"><span style="${gd()}">Meadow</span></p></li>` +
  `<ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;"><li dir="ltr" style="list-style-type:circle;${gd()}" aria-level="2"><p ${P} role="presentation"><span style="${gd()}">North </span><span style="${gd('font-style:italic;')}">edge</span></p></li></ul>` +
  `<li dir="ltr" style="list-style-type:disc;${gd()}" aria-level="1"><p ${P} role="presentation"><span style="${gd()}">Wood</span></p></li></ul>` +
  `<ol style="margin-top:0;margin-bottom:0;padding-inline-start:48px;"><li dir="ltr" style="list-style-type:decimal;${gd()}" aria-level="1"><p ${P} role="presentation"><span style="${gd()}">Count</span></p></li>` +
  `<li dir="ltr" style="list-style-type:decimal;${gd()}" aria-level="1"><p ${P} role="presentation"><span style="${gd()}">Record</span></p></li></ol><br>` +
  `<div dir="ltr" style="margin-left:0pt;" align="left"><table style="border:none;border-collapse:collapse;"><colgroup><col width="200" /><col width="120" /></colgroup><tbody>` +
  `<tr style="height:0pt"><td style="border-left:solid #000000 1pt;border-right:solid #000000 1pt;border-bottom:solid #000000 1pt;border-top:solid #000000 1pt;vertical-align:top;padding:5pt 5pt 5pt 5pt;overflow:hidden;overflow-wrap:break-word;"><p dir="ltr" style="line-height:1.2;margin-top:0pt;margin-bottom:0pt;"><span style="${gd('font-weight:700;')}">Species</span></p></td>` +
  `<td style="border-left:solid #000000 1pt;border-right:solid #000000 1pt;border-bottom:solid #000000 1pt;border-top:solid #000000 1pt;vertical-align:top;padding:5pt 5pt 5pt 5pt;overflow:hidden;overflow-wrap:break-word;"><p dir="ltr" style="line-height:1.2;margin-top:0pt;margin-bottom:0pt;"><span style="${gd('font-weight:700;')}">Seen</span></p></td></tr>` +
  `<tr style="height:0pt"><td style="border-left:solid #000000 1pt;vertical-align:top;padding:5pt 5pt 5pt 5pt;"><p dir="ltr" style="line-height:1.2;margin-top:0pt;margin-bottom:0pt;"><span style="${gd()}">Wren</span></p></td>` +
  `<td style="border-left:solid #000000 1pt;vertical-align:top;padding:5pt 5pt 5pt 5pt;"><p dir="ltr" style="line-height:1.2;margin-top:0pt;margin-bottom:0pt;"><span style="${gd()}">4</span></p></td></tr>` +
  `<tr style="height:0pt"><td style="border-left:solid #000000 1pt;vertical-align:top;padding:5pt 5pt 5pt 5pt;"><p dir="ltr" style="line-height:1.2;margin-top:0pt;margin-bottom:0pt;"><span style="${gd()}">Robin</span></p></td>` +
  `<td style="border-left:solid #000000 1pt;vertical-align:top;padding:5pt 5pt 5pt 5pt;"><p dir="ltr" style="line-height:1.2;margin-top:0pt;margin-bottom:0pt;"><span style="${gd()}">11</span></p></td></tr>` +
  `</tbody></table></div>` +
  `<hr><div><p ${P}><a href="#ftnt_ref1" id="ftnt1">[1]</a><span style="${gd('font-size:10pt;')}"> Counted at </span><span style="${gd('font-size:10pt;font-style:italic;')}">dawn</span><span style="${gd('font-size:10pt;')}">.</span></p></div>` +
  `</b><br class="Apple-interchange-newline">`;

/**
 * Word for Windows, with the clipboard's CF_HTML header (a paste event has it taken off; a raw read
 * may not): list paragraphs of the older kind (`MsoListParagraphCxSpFirst` with `mso-list:l0 level1
 * lfo1`, the bullet `·` in Symbol and the number `1.` inside `<![if !supportLists]>`), bullets and
 * numbers told apart by the `@list` rules; a Title paragraph; an equation (OMML in `<!--[if gte
 * msEquation 12]>`, a picture of it for others); a caption paragraph before a table; spaces in
 * `mso-spacerun` and a tab in `mso-tab-count`; a picture (VML in a comment, an `<img>` in
 * `<![if !vml]>`).
 */
export const WORD_WINDOWS = `Version:0.9
StartHTML:0000000105
EndHTML:0000009999
StartFragment:0000002000
EndFragment:0000009000
<html xmlns:v="urn:schemas-microsoft-com:vml"
xmlns:o="urn:schemas-microsoft-com:office:office"
xmlns:w="urn:schemas-microsoft-com:office:word"
xmlns:m="http://schemas.microsoft.com/office/2004/12/omml"
xmlns="http://www.w3.org/TR/REC-html40">

<head>
<meta http-equiv=Content-Type content="text/html; charset=utf-8">
<meta name=ProgId content=Word.Document>
<meta name=Generator content="Microsoft Word 15">
<meta name=Originator content="Microsoft Word 15">
<link rel=File-List
href="file:///C:/Users/someone/AppData/Local/Temp/msohtmlclip1/01/clip_filelist.xml">
<link rel=Edit-Time-Data
href="file:///C:/Users/someone/AppData/Local/Temp/msohtmlclip1/01/clip_editdata.mso">
<!--[if !mso]>
<style>
v\\:* {behavior:url(#default#VML);}
o\\:* {behavior:url(#default#VML);}
w\\:* {behavior:url(#default#VML);}
.shape {behavior:url(#default#VML);}
</style>
<![endif]-->
<style>
<!--
 /* Style Definitions */
 p.MsoNormal, li.MsoNormal, div.MsoNormal
	{mso-style-unhide:no;
	mso-style-qformat:yes;
	mso-style-parent:"";
	margin-top:0in;
	margin-right:0in;
	margin-bottom:8.0pt;
	margin-left:0in;
	line-height:107%;
	font-size:11.0pt;
	font-family:"Calibri",sans-serif;}
p.MsoCaption, li.MsoCaption, div.MsoCaption
	{mso-style-priority:35;
	mso-style-qformat:yes;
	margin-bottom:10.0pt;
	font-size:9.0pt;
	font-family:"Calibri",sans-serif;
	color:#44546A;
	font-style:italic;}
p.MsoTitle, li.MsoTitle, div.MsoTitle
	{mso-style-priority:10;
	margin:0in;
	font-size:28.0pt;
	font-family:"Calibri Light",sans-serif;
	letter-spacing:-.5pt;}
p.MsoListParagraphCxSpFirst, li.MsoListParagraphCxSpFirst, div.MsoListParagraphCxSpFirst
	{mso-style-type:export-only;
	margin-top:0in;
	margin-right:0in;
	margin-bottom:0in;
	margin-left:.5in;
	mso-add-space:auto;}
span.SpellE
	{mso-style-name:"";
	mso-spl-e:yes;}
 /* List Definitions */
 @list l0
	{mso-list-id:1543370371;
	mso-list-type:hybrid;
	mso-list-template-ids:-1289478718 67698689 67698691 67698693 67698689 67698691 67698693 67698689 67698691 67698693;}
@list l0:level1
	{mso-level-number-format:bullet;
	mso-level-text:\\F0B7;
	mso-level-tab-stop:none;
	mso-level-number-position:left;
	text-indent:-.25in;
	font-family:Symbol;}
@list l0:level2
	{mso-level-number-format:bullet;
	mso-level-text:o;
	mso-level-tab-stop:none;
	mso-level-number-position:left;
	text-indent:-.25in;
	font-family:"Courier New";}
@list l1
	{mso-list-id:2011591302;
	mso-list-type:hybrid;
	mso-list-template-ids:1034710594 67698703 67698713 67698715 67698703 67698713 67698715 67698703 67698713 67698715;}
@list l1:level1
	{mso-level-tab-stop:none;
	mso-level-number-position:left;
	text-indent:-.25in;}
-->
</style>
</head>

<body lang=EN-US style='tab-interval:.5in;word-wrap:break-word'>
<!--StartFragment-->

<p class=MsoTitle>Harvest report<o:p></o:p></p>

<p class=MsoNormal>Fruit picked this <span class=SpellE>wk</span>:<o:p></o:p></p>

<p class=MsoListParagraphCxSpFirst style='text-indent:-.25in;mso-list:l0 level1 lfo1'><![if !supportLists]><span
style='font-family:Symbol;mso-fareast-font-family:Symbol;mso-bidi-font-family:
Symbol'><span style='mso-list:Ignore'>·<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
</span></span></span><![endif]>Apples<o:p></o:p></p>

<p class=MsoListParagraphCxSpMiddle style='margin-left:1.0in;mso-add-space:
auto;text-indent:-.25in;mso-list:l0 level2 lfo1'><![if !supportLists]><span
style='font-family:"Courier New";mso-fareast-font-family:"Courier New"'><span
style='mso-list:Ignore'>o<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;
</span></span></span><![endif]>Green <i>and</i> red<o:p></o:p></p>

<p class=MsoListParagraphCxSpLast style='text-indent:-.25in;mso-list:l0 level1 lfo1'><![if !supportLists]><span
style='font-family:Symbol;mso-fareast-font-family:Symbol;mso-bidi-font-family:
Symbol'><span style='mso-list:Ignore'>·<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
</span></span></span><![endif]>Pears<o:p></o:p></p>

<p class=MsoNormal>The yield was <!--[if gte msEquation 12]><m:oMath><i
style='mso-bidi-font-style:normal'><span style='font-family:"Cambria Math",serif'><m:r>y</m:r><m:r>=</m:r></span></i><m:sSup><m:sSupPr><span
style='font-family:"Cambria Math",serif;mso-ascii-font-family:"Cambria Math";
font-style:italic;mso-bidi-font-style:normal'><m:ctrlPr></m:ctrlPr></span></m:sSupPr><m:e><i
style='mso-bidi-font-style:normal'><span style='font-family:"Cambria Math",serif'><m:r>x</m:r></span></i></m:e><m:sup><i
style='mso-bidi-font-style:normal'><span style='font-family:"Cambria Math",serif'><m:r>2</m:r></span></i></m:sup></m:sSup></m:oMath><![endif]--><![if !msEquation]><span
style='font-size:11.0pt;line-height:107%;font-family:"Calibri",sans-serif;
position:relative;top:3.0pt;mso-text-raise:-3.0pt'><!--[if gte vml 1]><v:shape
 id="_x0000_i1025" type="#_x0000_t75" style='width:34.5pt;height:15pt'>
 <v:imagedata src="file:///C:/Users/someone/AppData/Local/Temp/msohtmlclip1/01/clip_image001.png"
  o:title="" chromakey="white"/>
</v:shape><![endif]--><![if !vml]><img width=46 height=20
src="file:///C:/Users/someone/AppData/Local/Temp/msohtmlclip1/01/clip_image002.png"
v:shapes="_x0000_i1025"><![endif]></span><![endif]> per tree.<o:p></o:p></p>

<p class=MsoListParagraphCxSpFirst style='text-indent:-.25in;mso-list:l1 level1 lfo2'><![if !supportLists]><span
style='mso-bidi-font-family:Calibri;mso-bidi-theme-font:minor-latin'><span
style='mso-list:Ignore'>1.<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
</span></span></span><![endif]>Weigh the crates.<o:p></o:p></p>

<p class=MsoListParagraphCxSpLast style='text-indent:-.25in;mso-list:l1 level1 lfo2'><![if !supportLists]><span
style='mso-bidi-font-family:Calibri;mso-bidi-theme-font:minor-latin'><span
style='mso-list:Ignore'>2.<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
</span></span></span><![endif]>Note the total.<o:p></o:p></p>

<p class=MsoCaption style='keep-next:always'>Table 1: Crates by row</p>

<table class=MsoTableGrid border=1 cellspacing=0 cellpadding=0
 style='border-collapse:collapse;border:none;mso-border-alt:solid windowtext .5pt;
 mso-yfti-tbllook:1184;mso-padding-alt:0in 5.4pt 0in 5.4pt'>
 <tr style='mso-yfti-irow:0;mso-yfti-firstrow:yes'>
  <td width=312 valign=top style='width:233.75pt;border:solid windowtext 1.0pt;
  mso-border-alt:solid windowtext .5pt;padding:0in 5.4pt 0in 5.4pt'>
  <p class=MsoNormal style='margin-bottom:0in;line-height:normal'><b>Row<o:p></o:p></b></p>
  </td>
  <td width=312 valign=top style='width:233.75pt;border:solid windowtext 1.0pt;
  border-left:none;mso-border-left-alt:solid windowtext .5pt;mso-border-alt:
  solid windowtext .5pt;padding:0in 5.4pt 0in 5.4pt'>
  <p class=MsoNormal style='margin-bottom:0in;line-height:normal'><b>Crates<o:p></o:p></b></p>
  </td>
 </tr>
 <tr style='mso-yfti-irow:1'>
  <td width=312 valign=top style='width:233.75pt;border:solid windowtext 1.0pt;
  border-top:none;padding:0in 5.4pt 0in 5.4pt'>
  <p class=MsoNormal style='margin-bottom:0in;line-height:normal'>East<o:p></o:p></p>
  </td>
  <td width=312 valign=top style='width:233.75pt;border-top:none;border-left:
  none;border-bottom:solid windowtext 1.0pt;border-right:solid windowtext 1.0pt;
  padding:0in 5.4pt 0in 5.4pt'>
  <p class=MsoNormal style='margin-bottom:0in;line-height:normal'>14<o:p></o:p></p>
  </td>
 </tr>
 <tr style='mso-yfti-irow:2;mso-yfti-lastrow:yes'>
  <td width=312 valign=top style='width:233.75pt;border:solid windowtext 1.0pt;
  border-top:none;padding:0in 5.4pt 0in 5.4pt'>
  <p class=MsoNormal style='margin-bottom:0in;line-height:normal'>West<o:p></o:p></p>
  </td>
  <td width=312 valign=top style='width:233.75pt;border-top:none;border-left:
  none;border-bottom:solid windowtext 1.0pt;border-right:solid windowtext 1.0pt;
  padding:0in 5.4pt 0in 5.4pt'>
  <p class=MsoNormal style='margin-bottom:0in;line-height:normal'>9<o:p></o:p></p>
  </td>
 </tr>
</table>

<p class=MsoNormal><o:p>&nbsp;</o:p></p>

<p class=MsoNormal>Two<span style='mso-spacerun:yes'>&nbsp; </span>spaces, a
tab<span style='mso-tab-count:1'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; </span>and
a picture: <span style='mso-no-proof:yes'><!--[if gte vml 1]><v:shape
 id="Picture_x0020_1" o:spid="_x0000_i1026" type="#_x0000_t75" style='width:60pt;
 height:40pt;visibility:visible;mso-wrap-style:square'>
 <v:imagedata src="file:///C:/Users/someone/AppData/Local/Temp/msohtmlclip1/01/clip_image003.png"
  o:title=""/>
</v:shape><![endif]--><![if !vml]><img width=80 height=53
src="file:///C:/Users/someone/AppData/Local/Temp/msohtmlclip1/01/clip_image004.png"
v:shapes="Picture_x0020_1"><![endif]></span><o:p></o:p></p>

<!--EndFragment-->
</body>

</html>
`;

/**
 * LibreOffice Writer: a document `<style>`; headings with a class (`h2.western`); notes as
 * `<a class="sdfootnoteanc" href="#sdfootnote1sym"><sup>1</sup></a>` with the note in
 * `<div id="sdfootnote1">` at the end (and endnotes as `sdendnote`); `<font face>` for a
 * monospaced run; small capitals in a style; `<u>`, `<s>`; an empty paragraph `<p><br/></p>`.
 */
export const LIBREOFFICE = `<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.0 Transitional//EN">
<html>
<head>
	<meta http-equiv="content-type" content="text/html; charset=utf-8"/>
	<title></title>
	<meta name="generator" content="LibreOffice 24.2.4.2 (MacOSX)"/>
	<style type="text/css">
		@page { size: 21cm 29.7cm; margin: 2cm }
		p { line-height: 115%; margin-bottom: 0.25cm; background: transparent }
		h2 { margin-top: 0.35cm; margin-bottom: 0.21cm; background: transparent; page-break-after: avoid }
		h2.western { font-family: "Liberation Sans", sans-serif; font-size: 16pt; font-weight: bold }
		a:link { color: #000080; text-decoration: underline }
		p.sdfootnote-western { margin-left: 0.6cm; text-indent: -0.6cm; margin-bottom: 0cm; font-size: 10pt; line-height: 100% }
		a.sdfootnoteanc { font-size: 57% }
		a.sdendnoteanc { font-size: 57% }
	</style>
</head>
<body lang="en-GB" link="#000080" vlink="#800000" dir="ltr"><h2 class="western">Notes on <i>ink</i></h2>
<p style="line-height: 100%; margin-bottom: 0cm">Iron gall ink<a class="sdfootnoteanc" name="sdfootnote1anc" href="#sdfootnote1sym"><sup>1</sup></a>
fades to <font face="Liberation Mono, monospace">brown</font>; <span style="font-variant: small-caps">soot</span>
ink does not.<a class="sdendnoteanc" name="sdendnote1anc" href="#sdendnote1sym"><sup>i</sup></a></p>
<p style="line-height: 100%; margin-bottom: 0cm"><br/>

</p>
<p style="line-height: 100%; margin-bottom: 0cm">Second paragraph, <u>underlined</u> and <s>struck</s>.</p>
<div id="sdfootnote1"><p class="sdfootnote-western"><a class="sdfootnotesym" name="sdfootnote1sym" href="#sdfootnote1anc">1</a>Oak
	galls and iron salts.</p>
</div>
<div id="sdendnote1"><p class="sdendnote-western"><a class="sdendnotesym" name="sdendnote1sym" href="#sdendnote1anc">i</a>An
	endnote.</p>
</div>
</body>
</html>`;

/** Chrome's look of a copied element: the computed style written in. */
const cs = (more = ''): string =>
  `color: rgb(32, 33, 34); font-family: Georgia, serif; font-size: 16px; font-style: normal; font-variant-ligatures: normal; font-variant-caps: normal; font-weight: 400; letter-spacing: normal; orphans: 2; text-align: start; text-indent: 0px; text-transform: none; widows: 2; word-spacing: 0px; -webkit-text-stroke-width: 0px; white-space: normal; background-color: rgb(255, 255, 255); text-decoration-thickness: initial; text-decoration-style: initial; text-decoration-color: initial;${more}`;

/**
 * A web page copied in Chrome: `<meta charset='utf-8'>`, each top element with its computed style
 * written in; a numbered heading; `<em>`, `<strong>`, `<code>`; a reference to a note in the
 * page's own list (Wikipedia's `cite_note`, its `^` link back); a link with a fragment;
 * `&nbsp;`; a quotation with `<q>`; a nested list; Wikipedia's formula (hidden MathML with a TeX
 * annotation, a picture of it beside) and KaTeX's (MathML with its annotation, the drawn copy
 * `aria-hidden`); a picture; a script; preformatted code.
 */
export const WEB_PAGE =
  `<meta charset='utf-8'><h2 style="${cs('font-size: 24px; font-weight: 700;')}">1. Background</h2>` +
  `<p style="${cs()}">Bees <em>dance</em> to show where food is<sup id="cite_ref-1" class="reference"><a href="#cite_note-1">[1]</a></sup>; the angle&nbsp;gives the direction and the length<span>&nbsp;</span><strong>the distance</strong>. ` +
  `See <a href="https://example.net/bees?lang=en#dance" title="Bees">the bee page</a> or call <code>waggle()</code>.</p>` +
  `<blockquote style="${cs('margin: 1em 2em;')}"><p>A line with “curly” quotes and a <q>short</q> one.</p></blockquote>` +
  `<ul style="${cs()}"><li>Pollen</li><li>Nectar<ul><li>Clover</li></ul></li></ul>` +
  `<p style="${cs()}">The energy is <span class="mwe-math-element"><span class="mwe-math-mathml-inline mwe-math-mathml-a11y" style="display: none;"><math xmlns="http://www.w3.org/1998/Math/MathML" alttext="{\\displaystyle E=mc^{2}}"><semantics><mrow class="MJX-TeXAtom-ORD"><mstyle displaystyle="true" scriptlevel="0"><mi>E</mi><mo>=</mo><mi>m</mi><msup><mi>c</mi><mrow class="MJX-TeXAtom-ORD"><mn>2</mn></mrow></msup></mstyle></mrow><annotation encoding="application/x-tex">{\\displaystyle E=mc^{2}}</annotation></semantics></math></span>` +
  `<img src="https://example.net/media/math/render/svg/0a1b2c" class="mwe-math-fallback-image-inline mw-invert skin-invert" aria-hidden="true" style="vertical-align: -0.338ex; width:9.97ex; height:2.676ex;" alt="{\\displaystyle E=mc^{2}}"></span> and ` +
  `<span class="katex"><span class="katex-mathml"><math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><mrow><msup><mi>a</mi><mn>2</mn></msup><mo>+</mo><msup><mi>b</mi><mn>2</mn></msup></mrow><annotation encoding="application/x-tex">a^2+b^2</annotation></semantics></math></span>` +
  `<span class="katex-html" aria-hidden="true"><span class="base"><span class="strut" style="height:0.8974em;vertical-align:-0.0833em;"></span><span class="mord"><span class="mord mathnormal">a</span><span class="msupsub"><span class="vlist-t"><span class="vlist-r"><span class="vlist" style="height:0.8141em;"><span style="top:-3.063em;margin-right:0.05em;"><span class="pstrut" style="height:2.7em;"></span><span class="sizing reset-size6 size3 mtight"><span class="mord mtight">2</span></span></span></span></span></span></span></span></span></span></span>.</p>` +
  `<p style="${cs()}"><img src="https://example.net/hive.jpg" alt="A hive" width="300"><script>document.title = 'changed'</script>Under the picture.</p>` +
  `<pre style="${cs('font-family: monospace;')}"><code>for b in bees:\n    b.dance()</code></pre>` +
  `<h3 style="${cs('font-weight: 700;')}">References</h3>` +
  `<ol class="references" style="${cs()}"><li id="cite_note-1"><span class="mw-cite-backlink"><b><a href="#cite_ref-1" aria-label="Jump up">^</a></b></span> <span class="reference-text">A. Writer, <i>On Bees</i>, 1999.</span></li></ol>`;

/** A phrase copied from a web page: one `<span>` with the computed style (`display: inline !important`). */
export const WEB_PHRASE = `<meta charset='utf-8'><span style="${cs('display: inline !important; float: none;')}">it’s 50% “done”</span>`;

/** Program code copied from an editor (VS Code's form): every run in a monospaced font. */
export const CODE_EDITOR = `<meta charset='utf-8'><div style="color: #d4d4d4;background-color: #1e1e1e;font-family: Menlo, Monaco, 'Courier New', monospace;font-weight: normal;font-size: 12px;line-height: 18px;white-space: pre;"><div><span style="color: #569cd6;">const</span><span style="color: #d4d4d4;"> x = </span><span style="color: #b5cea8;">1</span><span style="color: #d4d4d4;">;</span></div></div>`;

/** Every source, for the typesetting test: its name, the clipboard's HTML, and text the page must show. */
export const RICH_SOURCES: Array<{ name: string; html: string; shows: string[] }> = [
  { name: 'Word for the Mac', html: WORD_MAC, shows: ['conventions are arbitrary', 'A footnote with emphasis and a 50% share & more.', 'An endnote.', 'project page', 'Numbered two', 'A quoted passage set apart.', 'North', 'Some commented words with inserted text'] },
  { name: 'Word for Windows', html: WORD_WINDOWS, shows: ['Harvest report', 'Green and red', 'The yield was per tree.', 'Weigh the crates.', 'Crates by row', 'West'] },
  { name: 'Google Docs', html: GOOGLE_DOCS, shows: ['Field notes', 'Plain, bold, italic, both, underlined', 'survey page', 'North edge', 'Counted at dawn.', 'Robin'] },
  { name: 'TextEdit', html: APPLE_TEXTEDIT, shows: ['conventions are arbitrary', 'Nested item', 'Last line.'] },
  { name: 'Word through Cocoa', html: APPLE_FROM_WORD, shows: ['Introduction', 'First item', 'Numbered two', 'South'] },
  { name: 'LibreOffice', html: LIBREOFFICE, shows: ['Iron gall ink', 'Oak galls and iron salts.', 'An endnote.', 'Second paragraph'] },
  { name: 'a web page', html: WEB_PAGE, shows: ['Bees dance to show where food is', 'A. Writer, On Bees, 1999.', 'the bee page', 'Clover', 'Under the picture.', 'b.dance()'] },
];
