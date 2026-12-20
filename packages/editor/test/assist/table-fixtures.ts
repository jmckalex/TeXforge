/**
 * Clipboard contents as spreadsheets and browsers put them there, written by hand after the
 * structure each program uses, with made-up data. Shared by the unit tests (paste-table.test.ts)
 * and the typesetting test (core/test/integration/paste-table.test.ts).
 */

/**
 * Excel (Mac and Windows): a whole HTML document. Office namespaces on `<html>`; a `<style>`
 * inside an HTML comment whose classes (`.xl65`) carry the look, `font-weight:700` for bold and
 * `font-weight:400` as the default on `td`; unquoted attributes (`height=21`, `class=xl65`);
 * `<!--StartFragment-->` inside the table; `<col>` elements; a formula in `x:fmla` while the cell
 * shows its value; numbers right-aligned by `align=right`.
 */
export const EXCEL = `<html xmlns:v="urn:schemas-microsoft-com:vml"
xmlns:o="urn:schemas-microsoft-com:office:office"
xmlns:x="urn:schemas-microsoft-com:office:excel"
xmlns="http://www.w3.org/TR/REC-html40">

<head>
<meta http-equiv=Content-Type content="text/html; charset=utf-8">
<meta name=ProgId content=Excel.Sheet>
<meta name=Generator content="Microsoft Excel 15">
<style>
<!--table
	{mso-displayed-decimal-separator:"\\.";
	mso-displayed-thousand-separator:"\\,";}
@page
	{margin:.75in .7in .75in .7in;
	mso-header-margin:.3in;}
tr
	{mso-height-source:auto;}
td
	{padding-top:1px;
	color:black;
	font-size:12.0pt;
	font-weight:400;
	font-style:normal;
	font-family:Calibri, sans-serif;
	border:none;
	white-space:nowrap;}
.xl65
	{font-weight:700;}
.xl66
	{font-weight:700;
	text-align:center;}
.xl67
	{font-style:italic;}
-->
</style>
</head>

<body link="#0563C1" vlink="#954F72">

<table border=0 cellpadding=0 cellspacing=0 width=261 style='border-collapse:
 collapse;width:196pt'>
<!--StartFragment-->
 <col width=87 span=3 style='width:65pt'>
 <tr height=21 style='height:16.0pt'>
  <td height=21 class=xl65 width=87 style='height:16.0pt;width:65pt'>Sample</td>
  <td class=xl66 width=87 style='width:65pt'>Mass (g)</td>
  <td class=xl66 width=87 style='width:65pt'>Yield (%)</td>
 </tr>
 <tr height=21 style='height:16.0pt'>
  <td height=21 style='height:16.0pt'>Alpha</td>
  <td align=right>12.5</td>
  <td align=right x:fmla="=B2*6.48">81</td>
 </tr>
 <tr height=21 style='height:16.0pt'>
  <td height=21 class=xl67 style='height:16.0pt'>Beta &amp; Gamma</td>
  <td align=right>3.25</td>
  <td align=right x:fmla="=B3*2.3">7.5</td>
 </tr>
<!--EndFragment-->
</table>

</body>

</html>
`;

/** The tab-separated text Excel puts beside it. */
export const EXCEL_TEXT = 'Sample\tMass (g)\tYield (%)\r\nAlpha\t12.5\t81\r\nBeta & Gamma\t3.25\t7.5\r\n';

/**
 * Excel with merged cells: a heading over two columns (`colspan=2`), a label down two rows
 * (`rowspan=2`), empty cells, and Windows' clipboard header (`Version:0.9`, the offsets) before
 * the markup, as the HTML clipboard format has it there.
 */
export const EXCEL_MERGED = `Version:0.9
StartHTML:0000000105
EndHTML:0000001400
StartFragment:0000000700
EndFragment:0000001350
<html xmlns:x="urn:schemas-microsoft-com:office:excel">
<head><style>
<!--.xl70 {font-weight:700; text-align:center;}
.xl71 {font-weight:700;}
-->
</style></head>
<body>
<table border=0 cellpadding=0 cellspacing=0>
<!--StartFragment-->
 <tr height=20>
  <td height=20 class=xl71></td>
  <td colspan=2 class=xl70>Trial</td>
 </tr>
 <tr height=20>
  <td height=20 class=xl71>Site</td>
  <td class=xl71>First</td>
  <td class=xl71>Second</td>
 </tr>
 <tr height=20>
  <td rowspan=2 height=40>North</td>
  <td align=right>1.5</td>
  <td align=right>2.0</td>
 </tr>
 <tr height=20>
  <td height=20 align=right>1.75</td>
  <td></td>
 </tr>
 <tr height=20>
  <td height=20>South</td>
  <td align=right>0.5</td>
  <td align=right>3.25</td>
 </tr>
<!--EndFragment-->
</table>
</body>
</html>`;

export const EXCEL_MERGED_TEXT = '\tTrial\t\nSite\tFirst\tSecond\nNorth\t1.5\t2.0\n\t1.75\t\nSouth\t0.5\t3.25\n';

/**
 * Google Sheets: no `<html>` or `<head>`; a `<meta charset>`, the `<google-sheets-html-origin>`
 * element, a `<style>` in a comment, then the table with `data-sheets-root`. Every cell's look is
 * inline (`font-weight:bold`, `font-style:italic`, `text-align:right`); the value and formula are
 * in `data-sheets-value` and `data-sheets-formula` (JSON with entities), the shown text is the
 * content; a line break in a cell is `<br>`; empty cells are `<td style="…"></td>`.
 */
export const SHEETS =
  '<meta charset="utf-8"><google-sheets-html-origin><style type="text/css"><!--td {border: 1px solid #cccccc;}br {mso-data-placement:same-cell;}--></style>' +
  '<table xmlns="http://www.w3.org/1999/xhtml" cellspacing="0" cellpadding="0" dir="ltr" border="1" style="table-layout:fixed;font-size:10pt;font-family:Arial;width:0px;border-collapse:collapse;border:none" data-sheets-root="1">' +
  '<colgroup><col width="100"/><col width="100"/><col width="120"/></colgroup><tbody>' +
  '<tr style="height:21px;"><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;font-weight:bold;">City</td>' +
  '<td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;font-weight:bold;">Visitors</td>' +
  '<td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;font-weight:bold;">Notes</td></tr>' +
  '<tr style="height:21px;"><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;">Springfield</td>' +
  '<td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;text-align:right;" data-sheets-value="{&quot;1&quot;:3,&quot;3&quot;:1250}" data-sheets-formula="=R[0]C[1]*10">1,250</td>' +
  '<td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;font-style:italic;" data-sheets-value="{&quot;1&quot;:2,&quot;2&quot;:&quot;R&amp;D site&quot;}">R&amp;D site</td></tr>' +
  '<tr style="height:21px;"><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;">Shelbyville</td>' +
  '<td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;text-align:right;" data-sheets-value="{&quot;1&quot;:3,&quot;3&quot;:980}">980</td>' +
  '<td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;">50% up<br>on last year</td></tr>' +
  '<tr style="height:21px;"><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;">Ogdenville</td>' +
  '<td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;text-align:right;" data-sheets-value="{&quot;1&quot;:3,&quot;3&quot;:75}">75</td>' +
  '<td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;"></td></tr>' +
  '</tbody></table>';

export const SHEETS_TEXT = 'City\tVisitors\tNotes\nSpringfield\t1,250\tR&D site\nShelbyville\t980\t"50% up\non last year"\nOgdenville\t75\t';

/**
 * Numbers (the Cocoa HTML writer): a strict HTML 4.01 document, `Generator` "Cocoa HTML Writer",
 * a `<style>` of class rules for paragraphs, spans, the table and its cells (`p.p2` right-aligns,
 * none sets a weight); each cell's text in a `<p>` and a `<span>`, bold as `<b>`; whitespace and
 * line breaks between the elements.
 */
export const NUMBERS = `<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01//EN" "http://www.w3.org/TR/html4/strict.dtd">
<html>
<head>
<meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
<meta http-equiv="Content-Style-Type" content="text/css">
<title></title>
<meta name="Generator" content="Cocoa HTML Writer">
<style type="text/css">
p.p1 {margin: 0.0px 0.0px 0.0px 0.0px; font: 10.0px 'Helvetica Neue'}
p.p2 {margin: 0.0px 0.0px 0.0px 0.0px; text-align: right; font: 10.0px 'Helvetica Neue'}
span.s1 {font-kerning: none}
table.t1 {border-collapse: collapse}
td.td1 {width: 76.0px; height: 13.0px; background-color: #d4d4d4; border-style: solid; border-width: 1.0px 1.0px 1.0px 1.0px; border-color: #a5a5a5 #a5a5a5 #a5a5a5 #a5a5a5; padding: 4.0px 4.0px 4.0px 4.0px}
td.td2 {width: 76.0px; height: 13.0px; border-style: solid; border-width: 1.0px 1.0px 1.0px 1.0px; border-color: #a5a5a5 #a5a5a5 #a5a5a5 #a5a5a5; padding: 4.0px 4.0px 4.0px 4.0px}
</style>
</head>
<body>
<table cellspacing="0" cellpadding="0" class="t1">
<tbody>
<tr>
<td valign="top" class="td1">
<p class="p1"><span class="s1"><b>Item</b></span></p>
</td>
<td valign="top" class="td1">
<p class="p1"><span class="s1"><b>Price</b></span></p>
</td>
<td valign="top" class="td1">
<p class="p1"><span class="s1"><b>Code</b></span></p>
</td>
</tr>
<tr>
<td valign="top" class="td2">
<p class="p1"><span class="s1">Tea</span></p>
</td>
<td valign="top" class="td2">
<p class="p2"><span class="s1">$4.20</span></p>
</td>
<td valign="top" class="td2">
<p class="p1"><span class="s1">T_01</span></p>
</td>
</tr>
<tr>
<td valign="top" class="td2">
<p class="p1"><span class="s1">Cake</span></p>
</td>
<td valign="top" class="td2">
<p class="p2"><span class="s1">$12.00</span></p>
</td>
<td valign="top" class="td2">
<p class="p1"><span class="s1">#C~2</span></p>
</td>
</tr>
</tbody>
</table>
</body>
</html>
`;

export const NUMBERS_TEXT = 'Item\tPrice\tCode\nTea\t$4.20\tT_01\nCake\t$12.00\t#C~2\n';

/**
 * LibreOffice Calc, as older versions write it: upper-case tags and attributes, unquoted values,
 * `COLS=` and `<COLGROUP>`, `<B>` and `<I>` for the look, `SDVAL`/`SDNUM` holding the value, and
 * `<BR>` alone in an empty cell; a `<FONT>` around some text.
 */
export const LIBREOFFICE = `<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.0 Transitional//EN">
<HTML>
<HEAD>
	<META HTTP-EQUIV="CONTENT-TYPE" CONTENT="text/html; charset=utf-8">
	<TITLE></TITLE>
	<META NAME="GENERATOR" CONTENT="LibreOffice">
	<STYLE>
		<!--
		BODY,DIV,TABLE,THEAD,TBODY,TFOOT,TR,TH,TD,P { font-family:"Liberation Sans"; font-size:x-small }
		 -->
	</STYLE>
</HEAD>
<BODY TEXT="#000000">
<TABLE FRAME=VOID CELLSPACING=0 COLS=3 RULES=NONE BORDER=0>
	<COLGROUP><COL WIDTH=86><COL WIDTH=86><COL WIDTH=86></COLGROUP>
	<TBODY>
		<TR>
			<TD WIDTH=86 HEIGHT=17 ALIGN=LEFT><B>Run</B></TD>
			<TD WIDTH=86 ALIGN=LEFT><B>Time (s)</B></TD>
			<TD WIDTH=86 ALIGN=LEFT><B>Note</B></TD>
		</TR>
		<TR>
			<TD HEIGHT=17 ALIGN=RIGHT SDVAL="1" SDNUM="1033;">1</TD>
			<TD ALIGN=RIGHT SDVAL="0.25" SDNUM="1033;">0.25</TD>
			<TD ALIGN=LEFT><BR></TD>
		</TR>
		<TR>
			<TD HEIGHT=17 ALIGN=RIGHT SDVAL="2" SDNUM="1033;">2</TD>
			<TD ALIGN=RIGHT SDVAL="1.5" SDNUM="1033;">1.5</TD>
			<TD ALIGN=LEFT><I><FONT COLOR="#000000">warm-up</FONT></I></TD>
		</TR>
	</TBODY>
</TABLE>
</BODY>
</HTML>
`;

export const LIBREOFFICE_TEXT = 'Run\tTime (s)\tNote\n1\t0.25\t\n2\t1.5\twarm-up\n';

/** LibreOffice as recent versions write it: lower case, quoted values, a merged heading. */
export const LIBREOFFICE_NEW = `<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.0 Transitional//EN">
<html>
<head>
	<meta http-equiv="content-type" content="text/html; charset=utf-8"/>
	<title></title>
	<meta name="generator" content="LibreOffice 24.2"/>
	<style type="text/css">
		body,div,table,thead,tbody,tfoot,tr,th,td,p { font-family:"Liberation Sans"; font-size:x-small }
		a.comment-indicator:hover + comment { background:#ffd; position:absolute; display:block; border:1px solid black; padding:0.5em;  }
	</style>
</head>
<body>
<table cellspacing="0" border="0">
	<colgroup width="86" span="3"></colgroup>
	<tr>
		<td colspan=3 height="17" align="center" valign=bottom><b><font color="#000000">Totals</font></b></td>
		</tr>
	<tr>
		<td height="17" align="left" valign=bottom><font color="#000000">A</font></td>
		<td align="right" valign=bottom sdval="10" sdnum="1033;"><font color="#000000">10</font></td>
		<td align="right" valign=bottom sdval="20" sdnum="1033;"><font color="#000000">20</font></td>
	</tr>
	<tr>
		<td height="17" align="left" valign=bottom><font color="#000000">B</font></td>
		<td align="right" valign=bottom sdval="30" sdnum="1033;"><font color="#000000">30</font></td>
		<td align="right" valign=bottom sdval="40" sdnum="1033;"><font color="#000000">40</font></td>
	</tr>
</table>
</body>
</html>
`;

export const LIBREOFFICE_NEW_TEXT = 'Totals\t\t\nA\t10\t20\nB\t30\t40\n';

/** A table copied from a web page in a browser: `<thead>` with `<th>`, the plain text tab-separated. */
export const WEB_TABLE =
  '<meta charset="utf-8"><table class="wikitable"><thead><tr><th>Planet</th><th>Moons</th></tr></thead><tbody><tr><td>Mars</td><td>2</td></tr><tr><td>Neptune</td><td>16</td></tr></tbody></table>';
export const WEB_TABLE_TEXT = 'Planet\tMoons\nMars\t2\nNeptune\t16';

/** A page with a table in it: the paragraph around it makes it text. */
export const WEB_PAGE = '<meta charset="utf-8"><p>Before the table.</p><table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table><p>After.</p>';
export const WEB_PAGE_TEXT = 'Before the table.\n\na\tb\nc\td\n\nAfter.';

/** A code view drawn as a table (line numbers and lines): its plain text has no tabs, so it is text. */
export const CODE_VIEW =
  '<table class="highlight"><tr><td class="blob-num" data-line-number="1"></td><td class="blob-code">int main(void) {</td></tr><tr><td class="blob-num" data-line-number="2"></td><td class="blob-code">  return 0;</td></tr></table>';
export const CODE_VIEW_TEXT = 'int main(void) {\n  return 0;';

/** Every source, for the typesetting test: HTML, its plain text. */
export const SOURCES: ReadonlyArray<{ name: string; html: string; text: string }> = [
  { name: 'Excel', html: EXCEL, text: EXCEL_TEXT },
  { name: 'Excel, merged cells', html: EXCEL_MERGED, text: EXCEL_MERGED_TEXT },
  { name: 'Google Sheets', html: SHEETS, text: SHEETS_TEXT },
  { name: 'Numbers', html: NUMBERS, text: NUMBERS_TEXT },
  { name: 'LibreOffice', html: LIBREOFFICE, text: LIBREOFFICE_TEXT },
  { name: 'LibreOffice, merged heading', html: LIBREOFFICE_NEW, text: LIBREOFFICE_NEW_TEXT },
  { name: 'a web page’s table', html: WEB_TABLE, text: WEB_TABLE_TEXT },
  { name: 'tab-separated text', html: '', text: 'Key\tValue\tUnit\nalpha_1\t0.5\t%\nbeta\t-2.75\t$\n' },
  { name: 'escaping', html: '', text: 'Sign\tMeaning\n& % $ #\tspecials {a} ~ ^ \\\\ < > |\n' },
];
