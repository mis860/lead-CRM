import { ENV } from './env';

/** Builds the approved Panache one-page A4 portrait quotation PDF. */
export async function buildQuotationPdf(p: any, items: any[], total: number, gstPercent: number, gstAmount: number, grandTotal: number): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 841.89, H = 595.28, PAGE_W = 595.28, PAGE_H = 841.89, SX = PAGE_W / W, SY = PAGE_H / H, FS = 0.72, L = 24, R = 818, CW = R - L;
  const INDIGO = rgb(0.31, 0.27, 0.78), DARK = rgb(0.08, 0.09, 0.13);
  const GRAY = rgb(0.36, 0.38, 0.42), BORDER = rgb(0.82, 0.83, 0.88);
  const PALE = rgb(0.94, 0.94, 0.98), WHITE = rgb(1, 1, 1);
  const safe = (v: any) => String(v ?? '').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
  const inr = (v: any) => {
    const n = Number(v);
    return Number.isFinite(n) ? n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : safe(v);
  };
  let page = doc.addPage([PAGE_W, PAGE_H]);
  // Sanitize every coordinate before passing it to pdf-lib. Historical rows can
  // contain null/invalid numeric values; a single NaN must not abort PDF creation.
  const finite = (v: any, fallback = 0) => Number.isFinite(Number(v)) ? Number(v) : fallback;
  const X = (x: number) => finite(x, L) * SX;
  const Y = (top: number) => PAGE_H - finite(top, 0) * SY;
  const tw = (t: any, f: any, s: number) => {
    const width = f.widthOfTextAtSize(safe(t), Math.max(1, finite(s, 7) * FS)) / SX;
    return Number.isFinite(width) ? width : 0;
  };
  const txt = (t: any, x: number, top: number, s = 7, f = font, c = DARK) => {
    const size = Math.max(1, finite(s, 7));
    page.drawText(safe(t), { x: X(x), y: Y(top) - (size * FS) * 0.35, size: size * FS, font: f, color: c });
  };
  const right = (t: any, x: number, top: number, s = 7, f = font, c = DARK) => txt(t, finite(x, R) - tw(t, f, s), top, s, f, c);
  const center = (t: any, x: number, top: number, s = 7, f = font, c = DARK) => txt(t, finite(x, W / 2) - tw(t, f, s) / 2, top, s, f, c);
  const rect = (x: number, top: number, w: number, h: number, color: any, border = BORDER) =>
    page.drawRectangle({ x: X(x), y: Y(top) - Math.max(0, finite(h, 0)) * SY, width: Math.max(0, finite(w, 0)) * SX, height: Math.max(0, finite(h, 0)) * SY, color, borderColor: border, borderWidth: 0.45 });
  const line = (x1: number, x2: number, top: number, color = BORDER, width = 0.45) =>
    page.drawLine({ start: { x: X(x1), y: Y(top) }, end: { x: X(x2), y: Y(top) }, color, thickness: Math.max(0.1, finite(width, 0.45)) });
  const wrap = (value: any, maxW: number, size = 6.5, f = font): string[] => {
    const result: string[] = [];
    for (const para of safe(value).split(/\r?\n/)) {
      let current = '';
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const candidate = current ? current + ' ' + word : word;
        if (tw(candidate, f, size) <= maxW) current = candidate;
        else { if (current) result.push(current); current = word; }
      }
      result.push(current);
    }
    return result.length ? result : [''];
  };

  // Brand header (uses the existing approved Panache header asset).
  let header: any = null;
  if (/^https?:\/\//i.test(ENV.QUOTATION_HEADER_URL || '')) {
    try {
      const res = await fetch(ENV.QUOTATION_HEADER_URL);
      if (res.ok) {
        const bytes = await res.arrayBuffer();
        header = new Uint8Array(bytes)[0] === 0x89 ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
      }
    } catch (_) { /* bundled asset fallback */ }
  }
  if (!header) {
    try {
      const { QUOTATION_HEADER_B64 } = await import('./quotation-header-data');
      header = await doc.embedPng(Buffer.from(QUOTATION_HEADER_B64, 'base64'));
    } catch (e) { console.error('quotation header failed:', e); }
  }
  if (header) {
    const maxW = 390, maxH = 38, scale = Math.min(maxW / header.width, maxH / header.height);
    const w = header.width * scale, h = header.height * scale;
    page.drawImage(header, { x: X((W - w) / 2), y: Y(8) - h * SX, width: w * SX, height: h * SX });
  } else {
    center('PANACHE EVENTS PVT. LTD.', W / 2, 20, 17, bold, INDIGO);
    center('Elegance Personified....', W / 2, 32, 6.5, font, GRAY);
  }
  line(L, R, 47, INDIGO, 1);
  center('QUOTATION', W / 2, 59, 13, bold, INDIGO);
  line(L, R, 70, INDIGO, 0.8);

  // Customer and quotation information: two balanced columns.
  const infoTop = 78, infoH = 73, split = 421;
  rect(L, infoTop, CW, infoH, WHITE);
  rect(L, infoTop, CW, 15, PALE, PALE);
  line(split, split, infoTop, BORDER);
  center('QUOTATION TO', (L + split) / 2, infoTop + 8, 7.1, bold, DARK);
  center('QUOTATION DETAILS', (split + R) / 2, infoTop + 8, 7.1, bold, DARK);
  const left = [
    ['Customer / Company', p.customerName], ['Contact Person', p.contactPerson],
    ['Mobile No.', p.mobile], ['Location', p.location],
  ];
  const validity = p.validity || '30 Days';
  const rightRows = [
    ['Quotation Date', p.quotationDate || p.eventDate], ['Validity', validity],
    ['Rental Duration', p.rentalDuration || p.days], ['Sales Person', p.salesPerson],
    ['Sales Mobile', p.salesPersonMobile],
  ];
  const rowGap = 10.2;
  left.forEach(([label, value], i) => {
    const y = infoTop + 25 + i * 11.3;
    txt(label, L + 9, y, 6.1, bold, GRAY); txt(value || '-', L + 145, y, 6.5, font, DARK);
  });
  rightRows.forEach(([label, value], i) => {
    const y = infoTop + 23 + i * rowGap;
    txt(label, split + 12, y, 6.1, bold, GRAY); txt(value || '-', split + 135, y, 6.5, font, DARK);
  });

  // Item details table, including independent Rate and Unit columns.
  txt('ITEM DETAILS', L + 8, 164, 7.3, bold, INDIGO);
  const tableTop = 174, headH = 17;
  const xs = [L, L + 48, L + 300, L + 405, L + 457, L + 535, L + 625, R];
  rect(L, tableTop, CW, headH, INDIGO, INDIGO);
  // Match the uploaded SHENDE quotation's table presentation while retaining
  // the separately requested Rate and Unit columns.
  const isMonthlyQuotation = items.some((it: any) => /month/i.test(String(it.rateUnit || '')));
  const headers = ['S. No.', 'Particulars', 'Area (Sq. Ft.)', 'Qty.', 'Rate', 'Unit', isMonthlyQuotation ? 'Monthly Amount' : 'Amount'];
  headers.forEach((h, i) => {
    const x1 = xs[i], x2 = xs[i + 1];
    if (i === 1) txt(h, x1 + 7, tableTop + 10, 6.5, bold, WHITE);
    else center(h, (x1 + x2) / 2, tableTop + 10, 6.2, bold, WHITE);
  });
  let y = tableTop + headH;
  const maxRows = Math.min(items.length, 6);
  const rowH = items.length > 4 ? 15 : 18;
  for (let i = 0; i < maxRows; i++) {
    const it = items[i];
    rect(L, y, CW, rowH, WHITE);
    const mid = y + rowH / 2 + 1;
    center(it.sno || i + 1, (xs[0] + xs[1]) / 2, mid, 6.3, font, GRAY);
    txt(wrap(it.particulars, xs[2] - xs[1] - 12, 6.2)[0], xs[1] + 7, mid, 6.2, font, DARK);
    center(it.size || '-', (xs[2] + xs[3]) / 2, mid, 6.2, font, DARK);
    center(it.qty || '-', (xs[3] + xs[4]) / 2, mid, 6.2, font, DARK);
    right(inr(it.rate), xs[5] - 9, mid, 6.2, font, DARK);
    center(it.rateUnit || 'Per Sq. Ft.', (xs[5] + xs[6]) / 2, mid, 5.8, font, DARK);
    const displayedItemAmount = (it.baseAmount !== undefined && /^(Per Day|Per Month)$/.test(String(it.rateUnit || ''))) ? it.baseAmount : it.amount;
    right(inr(displayedItemAmount), R - 9, mid, 6.2, bold, DARK);
    y += rowH;
  }
  if (items.length > maxRows) {
    txt('Additional items are included in the attached quotation details.', L + 7, y + 8, 5.8, font, GRAY);
    y += 12;
  }

  // Rental calculation summary. Monthly subtotal is distinguished from full rental value.
  const durationText = safe(p.rentalDuration || '');
  const hasMonthlyUnit = items.some((it: any) => /month/i.test(String(it.rateUnit || '')));
  const hasDayUnit = items.some((it: any) => /day/i.test(String(it.rateUnit || '')));
  const baseSubtotal = items.reduce((sum: number, it: any) =>
    sum + (Number.isFinite(Number(it.baseAmount)) ? Number(it.baseAmount) : Number(it.amount) || 0), 0);
  const subtotalLabel = hasMonthlyUnit ? 'MONTHLY SUBTOTAL' : hasDayUnit ? 'DAILY SUBTOTAL' : 'SUBTOTAL';
  const rentalLabel = (hasMonthlyUnit || hasDayUnit)
    ? 'TOTAL RENTAL VALUE (' + (durationText || safe(p.days || '-')).toUpperCase() + ')'
    : 'SUBTOTAL';
  const summaryTop = Math.max(y + 8, 263);
  const summaryX = 474, summaryW = R - summaryX, labelW = 270;
  const summaryRows: [string, string, boolean][] = [
    [subtotalLabel, inr(baseSubtotal), false],
    ['Rental Duration', durationText || safe(p.days || '-'), false],
    [rentalLabel, inr(total), false],
    ['GST (' + gstPercent + '%)', inr(gstAmount), false],
    ['GRAND TOTAL (INCLUDING GST)', inr(grandTotal), true],
  ];
  const summaryRowH = 14;
  summaryRows.forEach(([label, value, grand], i) => {
    const yy = summaryTop + i * summaryRowH;
    if (grand) rect(summaryX, yy - 7, summaryW, summaryRowH + 1, PALE, INDIGO);
    if (i === 0 || i === 2 || i === 3) line(summaryX, R, yy - 7, BORDER, 0.35);
    txt(label, summaryX + 9, yy + 1, grand ? 7 : 6.5, grand ? bold : font, grand ? INDIGO : DARK);
    right(value, R - 9, yy + 1, grand ? 8.2 : 6.7, bold, grand ? INDIGO : DARK);
  });

  // Remarks sit on the left, opposite the subtotal / rental summary on the right.
  const remarks = String(p.remarks || '').trim();
  let remarksBottom = summaryTop;
  if (remarks) {
    const remarksX = L + 7;
    const remarksWidth = Math.max(120, summaryX - L - 28);
    txt('REMARKS', remarksX, summaryTop + 2, 6.6, bold, INDIGO);
    const remarkLines = wrap(remarks, remarksWidth, 5.8);
    remarkLines.slice(0, 6).forEach((ln, i) => txt(ln, remarksX, summaryTop + 13 + i * 7, 5.8, font, DARK));
    remarksBottom = summaryTop + 13 + Math.min(remarkLines.length, 6) * 7;
  }
  // Keep the terms section below both columns so longer remarks never overlap totals.
  let termsTop = Math.max(summaryTop + summaryRows.length * summaryRowH + 9, remarksBottom + 9);
  line(L, R, termsTop, BORDER, 0.55);
  txt('WORK SCOPE & TERMS AND CONDITIONS', L + 7, termsTop + 10, 7, bold, INDIGO);
  const defaultTerms = [
    'Installation, dismantlement and labour charges are included.',
    'Payment Terms: 50% advance upon confirmation, 30% upon material delivery at site, and 20% immediately after installation completion.',
    'Any additional expenses beyond the approved scope will be charged only after client approval.',
    'Losses or damages, where applicable, will be recovered based on actual costs incurred.',
    'Extreme or unforeseen weather conditions may affect work. Necessary safety precautions will be taken to the extent reasonably practicable; responsibilities and liabilities will be subject to the agreed contract and applicable law.',
  ];
  const termsText = String(p.termsConditions || '').trim();
  const terms = termsText ? termsText.split(/\r?\n/).map((v: string) => v.replace(/^\s*\d+[.)]\s*/, '').trim()).filter(Boolean) : defaultTerms;
  let termY = termsTop + 21;
  terms.forEach((term: string, i: number) => {
    const lines = wrap((i + 1) + '. ' + term, CW - 14, 5.55);
    lines.slice(0, 2).forEach((ln, j) => { txt(ln, L + 8, termY, 5.55, font, DARK); termY += 6.3; });
  });

  // Salesperson and authorized signature.
  const sigY = Math.min(Math.max(termY + 4, 465), 493);
  line(L, R, sigY - 4, BORDER, 0.5);
  txt('For PANACHE EVENTS PVT. LTD.', L + 7, sigY + 7, 6.8, bold, DARK);
  txt(p.salesPerson || '', L + 7, sigY + 19, 6.6, font, DARK);
  txt('Sr. Business Development Manager', L + 7, sigY + 28, 5.8, font, DARK);
  txt('Mobile: ' + safe(p.salesPersonMobile || ''), L + 7, sigY + 37, 5.8, font, DARK);
  right('Authorized Signatory', R - 7, sigY + 24, 6.6, bold, DARK);
  right('Company Stamp & Signature', R - 7, sigY + 34, 5.8, font, DARK);

  // Footer exactly follows the approved sample's office and contact lines.
  line(L, R, 548, BORDER, 0.55);
  center('Head Office: 4F-04, Mahima Trinity Mall, Swez Farm, Jaipur-302020 (Rajasthan)', W / 2, 558, 5.8, font, GRAY);
  center('Branch Office: D-05, TCC, Satellite, Ahmedabad-380015 (Gujarat)', W / 2, 567, 5.8, font, GRAY);
  center('www.panacheevents.in  |  sales@panacheevents.in', W / 2, 576, 5.8, bold, INDIGO);

  return await doc.save();
}
