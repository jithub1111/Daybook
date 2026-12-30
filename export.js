// Export notes as a spreadsheet (.xlsx) or a printable page (made into a PDF by the desktop app).
// Shared by the desktop app (Node) and the phone app (browser).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DaybookExport = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // `o` is { from, to (YYYY-MM-DD or ''), col ('' for all), starred }. A note in a column that was
  // removed counts as being in the first one, like on the screen.
  function pick(lines, cols, o) {
    const known = new Set(cols.map((c) => c.id));
    const at = (l) => (known.has(l.col) ? l.col : cols[0].id);
    return lines.filter((l) => (!o.from || l.day >= o.from) && (!o.to || l.day <= o.to) && (!o.col || at(l) === o.col) && (!o.starred || l.starred))
      .map((l) => ({ ...l, column: cols.find((c) => c.id === at(l)).name }));
  }
  const dur = (s) => Math.floor((s || 0) / 60) + ':' + String(Math.round(s || 0) % 60).padStart(2, '0');
  const attText = (l) => (l.atts || []).map((a) => (a.kind === 'image' ? '[picture]' : '[voice note ' + dur(a.dur) + ']')).join(' ');
  const esc = (s) => String(s).replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------- spreadsheet ----------
  let table = null;
  function crc32(b) {
    if (!table) table = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1; return n >>> 0; });
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = table[(c ^ b[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  // A plain (uncompressed) zip file.
  function zip(files) {
    const enc = new TextEncoder(), parts = [], dir = []; let at = 0;
    const head = (sig, size, set) => { const u = new Uint8Array(size), v = new DataView(u.buffer); v.setUint32(0, sig, true); set(v); return u; };
    for (const [name, text] of files) {
      const n = enc.encode(name), d = enc.encode(text), crc = crc32(d), start = at;
      const common = (v, o) => { v.setUint16(o, 20, true); v.setUint16(o + 8, 0x21, true); v.setUint32(o + 10, crc, true); v.setUint32(o + 14, d.length, true); v.setUint32(o + 18, d.length, true); v.setUint16(o + 22, n.length, true); };
      const local = head(0x04034b50, 30, (v) => common(v, 4));
      parts.push(local, n, d); at += 30 + n.length + d.length;
      dir.push(head(0x02014b50, 46, (v) => { v.setUint16(4, 20, true); common(v, 6); v.setUint32(42, start, true); }), n);
    }
    const dirSize = dir.reduce((s, u) => s + u.length, 0);
    const end = head(0x06054b50, 22, (v) => { v.setUint16(8, files.length, true); v.setUint16(10, files.length, true); v.setUint32(12, dirSize, true); v.setUint32(16, at, true); });
    const all = [...parts, ...dir, end], out = new Uint8Array(at + dirSize + 22); let p = 0;
    for (const u of all) { out.set(u, p); p += u.length; }
    return out;
  }
  const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  // One row per note: Date, Time, Column, Starred, Note, Attachments. Dates and times are real ones,
  // so the spreadsheet can sort and filter by them. Notes are stored as text, never as formulas.
  function xlsx(notes) {
    const serial = (iso) => { const d = new Date(iso); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()) / 86400000 + 25569; };
    const str = (ref, s, st) => (s ? `<c r="${ref}" t="inlineStr"${st ? ` s="${st}"` : ''}><is><t xml:space="preserve">${esc(s).slice(0, 32000)}</t></is></c>` : '');
    const names = ['Date', 'Time', 'Column', 'Starred', 'Note', 'Pictures and voice notes'];
    const rows = [`<row r="1">${names.map((n, i) => str('ABCDEF'[i] + 1, n, 1)).join('')}</row>`];
    notes.forEach((l, i) => {
      const r = i + 2, s = serial(l.t), day = Math.floor(s);
      rows.push(`<row r="${r}"><c r="A${r}" s="2"><v>${day}</v></c><c r="B${r}" s="3"><v>${s - day}</v></c>${str('C' + r, l.column)}${str('D' + r, l.starred ? 'Yes' : '')}${str('E' + r, l.text, 4)}${str('F' + r, attText(l))}</row>`);
    });
    const M = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', P = 'http://schemas.openxmlformats.org/package/2006';
    return zip([
      ['[Content_Types].xml', XML + `<Types xmlns="${P}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
      ['_rels/.rels', XML + `<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ['xl/workbook.xml', XML + `<workbook xmlns="${M}" xmlns:r="${R}"><sheets><sheet name="Daybook" sheetId="1" r:id="rId1"/></sheets></workbook>`],
      ['xl/_rels/workbook.xml.rels', XML + `<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/styles" Target="styles.xml"/></Relationships>`],
      ['xl/styles.xml', XML + `<styleSheet xmlns="${M}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf xfId="0"/><xf fontId="1" xfId="0" applyFont="1"/><xf numFmtId="14" xfId="0" applyNumberFormat="1"/><xf numFmtId="18" xfId="0" applyNumberFormat="1"/><xf xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
      ['xl/worksheets/sheet1.xml', XML + `<worksheet xmlns="${M}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="2" width="12" customWidth="1"/><col min="3" max="3" width="14" customWidth="1"/><col min="4" max="4" width="9" customWidth="1"/><col min="5" max="5" width="80" customWidth="1"/><col min="6" max="6" width="26" customWidth="1"/></cols><sheetData>${rows.join('')}</sheetData><autoFilter ref="A1:F${notes.length + 1}"/></worksheet>`],
    ]);
  }

  // ---------- printable page ----------
  // `image(id)` gives a picture as a data: address, or null when it isn't on this computer.
  function html(notes, { title = 'Daybook', use24 = true, image = () => null } = {}) {
    const days = new Map();
    for (const l of notes) { if (!days.has(l.day)) days.set(l.day, []); days.get(l.day).push(l); }
    const time = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: use24 ? '2-digit' : 'numeric', minute: '2-digit', hourCycle: use24 ? 'h23' : 'h12' }).toLowerCase();
    const date = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }); };
    const pics = (l) => (l.atts || []).map((a) => { const u = a.kind === 'image' && image(a); return u ? `<img src="${esc(u)}">` : `<i>${esc(attText({ atts: [a] }))}</i>`; }).join(' ');
    const many = new Set(notes.map((l) => l.column)).size > 1;
    return `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><style>
body{font:11pt/1.45 "Segoe UI",system-ui,sans-serif;color:#1b1f24;margin:0}h1{font-size:17pt;margin:0 0 14pt}h2{font-size:12pt;margin:16pt 0 5pt;padding-bottom:3pt;border-bottom:1px solid #cfd5dc;break-after:avoid}
p{margin:0;padding:3pt 0 3pt 72pt;position:relative;white-space:pre-wrap;overflow-wrap:anywhere}time{position:absolute;left:0;color:#5d6875;font-size:10pt}b{color:#b98500}small{color:#5d6875;border:1px solid #cfd5dc;border-radius:3px;padding:0 4px;margin-right:5px}i{color:#5d6875}img{display:block;max-width:100%;max-height:230pt;margin:4pt 0;break-inside:avoid}</style>
<h1>${esc(title)}</h1>${[...days].map(([k, ls]) => `<h2>${esc(date(k))}</h2>` + ls.map((l) => `<p><time>${l.starred ? '<b>★</b> ' : ''}${esc(time(l.t))}</time>${many ? `<small>${esc(l.column)}</small>` : ''}${esc(l.text)}${l.atts && l.atts.length ? ' ' + pics(l) : ''}</p>`).join('')).join('')}`;
  }
  return { pick, xlsx, html, crc32 };
});
