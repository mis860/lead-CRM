import { ENV } from './env';

/** Builds the Panache quotation in a clean, premium A4 portrait layout. */
export async function buildQuotationPdf(p: any, items: any[], total: number, gstPercent: number, gstAmount: number, grandTotal: number): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 595.28, H = 841.89, M = 30, CW = W - M * 2;
  const C = {
    navy: rgb(0.12, 0.16, 0.36), indigo: rgb(0.30, 0.27, 0.77),
    ink: rgb(0.12, 0.14, 0.20), muted: rgb(0.39, 0.42, 0.49),
    line: rgb(0.84, 0.86, 0.91), pale: rgb(0.95, 0.95, 0.99),
    white: rgb(1, 1, 1), soft: rgb(0.975, 0.978, 0.99)
  };
  const page = doc.addPage([W, H]);
  const safe = (v: any) => String(v ?? '').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
  const money = (v: any) => {
    const n = Number(v);
    return Number.isFinite(n) ? 'Rs. ' + n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : safe(v);
  };
  const y = (top: number) => H - top;
  const text = (v: any, x: number, top: number, size = 8, f = font, color = C.ink) => {
    const value = safe(v);
    page.drawText(value, { x, y: y(top) - size * 0.82, size, font: f, color });
  };
  const right = (v: any, x: number, top: number, size = 8, f = font, color = C.ink) => {
    const value = safe(v);
    text(value, x - f.widthOfTextAtSize(value, size), top, size, f, color);
  };
  const center = (v: any, x: number, top: number, size = 8, f = font, color = C.ink) => {
    const value = safe(v);
    text(value, x - f.widthOfTextAtSize(value, size) / 2, top, size, f, color);
  };
  const rect = (x: number, top: number, w: number, h: number, fill: any, stroke = C.line, sw = 0.55) => {
    page.drawRectangle({ x, y: H - top - h, width: w, height: h, color: fill, borderColor: stroke, borderWidth: sw });
  };
  const rule = (x1: number, x2: number, top: number, color = C.line, thickness = 0.6) => {
    page.drawLine({ start: { x: x1, y: y(top) }, end: { x: x2, y: y(top) }, color, thickness });
  };
  const wrap = (value: any, maxW: number, size: number, f = font): string[] => {
    const lines: string[] = [];
    for (const para of safe(value).split(/\r?\n/)) {
      let line = '';
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const next = line ? line + ' ' + word : word;
        if (f.widthOfTextAtSize(next, size) <= maxW) line = next;
        else { if (line) lines.push(line); line = word; }
      }
      lines.push(line);
    }
    return lines.length ? lines : [''];
  };

  // Brand masthead: reuse the supplied Panache header artwork where configured.
  let header: any = null;
  if (String(ENV.QUOTATION_HEADER_URL || '').startsWith('https://') || String(ENV.QUOTATION_HEADER_URL || '').startsWith('http://')) {
    try {
      const response = await fetch(ENV.QUOTATION_HEADER_URL);
      if (response.ok) {
        const bytes = await response.arrayBuffer();
        header = new Uint8Array(bytes)[0] === 0x89 ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
      }
    } catch (_) { /* use bundled brand asset */ }
  }
  if (!header) {
    try {
      const { QUOTATION_HEADER_B64 } = await import('./quotation-header-data');
      header = await doc.embedPng(Buffer.from(QUOTATION_HEADER_B64, 'base64'));
    } catch (e) { console.error('quotation header failed:', e); }
  }
  if (header) {
    const scale = Math.min(360 / header.width, 48 / header.height);
    const iw = header.width * scale, ih = header.height * scale;
    page.drawImage(header, { x: (W - iw) / 2, y: H - 13 - ih, width: iw, height: ih });
  } else {
    center('PANACHE EVENTS PVT. LTD.', W / 2, 25, 19, bold, C.indigo);
    center('Elegance Personified....', W / 2, 48, 8, font, C.muted);
  }
  rule(M, W - M, 69, C.indigo, 1.25);
  center('QUOTATION', W / 2, 82, 15, bold, C.indigo);
  center('PROPOSAL & COMMERCIAL DETAILS', W / 2, 99, 6.5, bold, C.muted);
  rule(M, W - M, 111, C.line, 0.8);

  // Two-column customer and quotation details panel.
  const boxTop = 122, boxH = 104, half = CW / 2;
  rect(M, boxTop, CW, boxH, C.white, C.line, 0.7);
  rect(M, boxTop, CW, 22, C.pale, C.pale, 0);
  rule(M + half, M + half, boxTop + 22, C.line, 0.7);
  text('QUOTATION TO', M + 12, boxTop + 7, 8, bold, C.indigo);
  text('QUOTATION DETAILS', M + half + 12, boxTop + 7, 8, bold, C.indigo);
  const leftRows: [string, any][] = [
    ['Customer / Company', p.customerName], ['Contact Person', p.contactPerson],
    ['Mobile No.', p.mobile], ['Location', p.location]
  ];
  const rightRows: [string, any][] = [
    ['Quotation Date', p.quotationDate || p.eventDate], ['Validity', p.validity || '30 Days'],
    ['Rental Duration', p.rentalDuration || p.days], ['Sales Person', p.salesPerson],
    ['Sales Mobile', p.salesPersonMobile]
  ];
  leftRows.forEach(([label, value], i) => {
    const top = boxTop + 34 + i * 16;
    text(label, M + 12, top, 7, bold, C.muted);
    text(value || '-', M + 128, top, 7.5, font, C.ink);
  });
  rightRows.forEach(([label, value], i) => {
    const top = boxTop + 31 + i * 14;
    text(label, M + half + 12, top, 6.8, bold, C.muted);
    text(value || '-', M + half + 117, top, 7.2, font, C.ink);
  });

  // Item table with independent Rate and Unit columns.
  text('ITEM DETAILS', M + 1, 244, 9, bold, C.indigo);
  text('All amounts in Indian Rupees (INR)', W - M, 245, 6.3, font, C.muted);
  const tableTop = 258, headH = 25;
  const widths = [34, 174, 62, 35, 66, 66, 98];
  const xs = [M];
  widths.forEach(w => xs.push(xs[xs.length - 1] + w));
  rect(M, tableTop, CW, headH, C.indigo, C.indigo, 0.5);
  const headers = ['S.No.', 'Particulars', 'Area (Sq.Ft.)', 'Qty.', 'Rate', 'Unit', 'Amount'];
  headers.forEach((h, i) => {
    if (i === 1) text(h, xs[i] + 7, tableTop + 8, 7, bold, C.white);
    else center(h, (xs[i] + xs[i + 1]) / 2, tableTop + 8, 6.4, bold, C.white);
  });
  const list = Array.isArray(items) ? items : [];
  const rowH = list.length > 8 ? 14 : list.length > 5 ? 16 : 20;
  let cursor = tableTop + headH;
  list.forEach((it: any, i: number) => {
    const fill = i % 2 === 0 ? C.white : C.soft;
    rect(M, cursor, CW, rowH, fill, C.line, 0.35);
    const top = cursor + Math.max(3, (rowH - 7) / 2);
    center(it.sno || i + 1, (xs[0] + xs[1]) / 2, top, 6.7, font, C.muted);
    const descLines = wrap(it.particulars || '-', widths[1] - 12, 6.5);
    text(descLines[0], xs[1] + 7, top, 6.5, font, C.ink);
    center(it.size || '-', (xs[2] + xs[3]) / 2, top, 6.4, font, C.ink);
    center(it.qty || '-', (xs[3] + xs[4]) / 2, top, 6.4, font, C.ink);
    right(money(it.rate), xs[5] - 6, top, 6.2, font, C.ink);
    center(it.rateUnit || 'Per Sq. Ft.', (xs[5] + xs[6]) / 2, top, 5.8, font, C.ink);
    const shown = (it.baseAmount !== undefined && /^(Per Day|Per Month)$/i.test(String(it.rateUnit || ''))) ? it.baseAmount : it.amount;
    right(money(shown), xs[7] - 7, top, 6.3, bold, C.ink);
    cursor += rowH;
  });
  if (!list.length) {
    rect(M, cursor, CW, 22, C.white, C.line, 0.35);
    text('No quotation items', M + 9, cursor + 7, 7, font, C.muted);
    cursor += 22;
  }

  // Summary panel and optional remarks share a balanced two-column row.
  const duration = safe(p.rentalDuration || p.days || '-');
  const monthly = list.some((it: any) => /month/i.test(String(it.rateUnit || '')));
  const daily = list.some((it: any) => /day/i.test(String(it.rateUnit || '')));
  const baseSubtotal = list.reduce((sum: number, it: any) =>
    sum + (Number.isFinite(Number(it.baseAmount)) ? Number(it.baseAmount) : Number(it.amount) || 0), 0);
  const summaryTop = cursor + 14;
  const summaryX = 278, summaryW = W - M - summaryX;
  const remarkX = M + 4, remarkW = summaryX - remarkX - 14;
  const remarks = String(p.remarks || '').trim();
  if (remarks) {
    text('REMARKS', remarkX, summaryTop + 2, 8, bold, C.indigo);
    const remarkLines = wrap(remarks, remarkW, 7);
    remarkLines.slice(0, 7).forEach((line, i) => text(line, remarkX, summaryTop + 17 + i * 10, 7, font, C.ink));
  } else {
    text('PANACHE EVENTS', remarkX, summaryTop + 2, 8, bold, C.indigo);
    text('Thank you for considering our proposal.', remarkX, summaryTop + 17, 7, font, C.muted);
    text('We look forward to working with you.', remarkX, summaryTop + 28, 7, font, C.muted);
  }
  const summaryRows: [string, string, boolean][] = [
    [monthly ? 'MONTHLY SUBTOTAL' : daily ? 'DAILY SUBTOTAL' : 'SUBTOTAL', money(baseSubtotal), false],
    ['RENTAL DURATION', duration, false],
    [(monthly || daily) ? 'TOTAL RENTAL VALUE' : 'SUBTOTAL', money(total), false],
    ['GST (' + gstPercent + '%)', money(gstAmount), false],
    ['GRAND TOTAL (INCLUDING GST)', money(grandTotal), true]
  ];
  const summaryH = 18;
  summaryRows.forEach(([label, value, grand], i) => {
    const top = summaryTop + i * summaryH;
    rect(summaryX, top, summaryW, summaryH, grand ? C.pale : (i % 2 ? C.white : C.soft), grand ? C.indigo : C.line, grand ? 0.9 : 0.35);
    text(label, summaryX + 8, top + 5, grand ? 6.4 : 6.2, bold, grand ? C.indigo : C.muted);
    right(value, W - M - 8, top + 5, grand ? 8 : 6.6, bold, grand ? C.indigo : C.ink);
  });
  const termsTop = Math.max(summaryTop + summaryRows.length * summaryH + 15,
    summaryTop + (remarks ? Math.min(wrap(remarks, remarkW, 7).length, 7) * 10 + 22 : 43) + 12);
  rule(M, W - M, termsTop, C.line, 0.8);
  text('WORK SCOPE & TERMS AND CONDITIONS', M + 2, termsTop + 8, 8.5, bold, C.indigo);
  const defaultTerms = [
    'Installation, dismantlement and labour charges are included.',
    'Payment Terms: 50% advance upon confirmation, 30% upon material delivery at site, and 20% immediately after installation completion.',
    'Any additional expenses beyond the approved scope will be charged only after client approval.',
    'Losses or damages, where applicable, will be recovered based on actual costs incurred.',
    'Extreme or unforeseen weather conditions may affect work. Necessary safety precautions will be taken to the extent reasonably practicable; responsibilities and liabilities will be subject to the agreed contract and applicable law.'
  ];
  const termsText = String(p.termsConditions || '').trim();
  const terms = termsText ? termsText.split(/\r?\n/).map((v: string) => v.replace(/^\s*\d+[.)]\s*/, '').trim()).filter(Boolean) : defaultTerms;
  let termY = termsTop + 22;
  const termsSize = 6.4;
  const availableTermsBottom = 760;
  const lineStep = 8;
  const maxTermLines = Math.max(1, Math.floor((availableTermsBottom - termY) / lineStep));
  let usedTermLines = 0;
  for (let i = 0; i < terms.length && usedTermLines < maxTermLines; i++) {
    const lines = wrap((i + 1) + '. ' + terms[i], CW - 12, termsSize);
    for (const ln of lines) {
      if (usedTermLines >= maxTermLines) break;
      text(ln, M + 6, termY, termsSize, font, C.ink);
      termY += lineStep; usedTermLines++;
    }
  }

  // Signature block and fixed branded footer.
  const sigTop = Math.min(Math.max(termY + 13, 690), 766);
  rule(M, W - M, sigTop, C.line, 0.7);
  text('For PANACHE EVENTS PVT. LTD.', M + 5, sigTop + 10, 7.5, bold, C.navy);
  text(p.salesPerson || '', M + 5, sigTop + 27, 7.2, font, C.ink);
  text('Sr. Business Development Manager', M + 5, sigTop + 38, 6.5, font, C.muted);
  text('Mobile: ' + safe(p.salesPersonMobile || ''), M + 5, sigTop + 49, 6.5, font, C.muted);
  right('Authorized Signatory', W - M - 5, sigTop + 29, 7.2, bold, C.ink);
  right('Company Stamp & Signature', W - M - 5, sigTop + 41, 6.5, font, C.muted);
  rule(M, W - M, 806, C.indigo, 0.85);
  center('Head Office: 4F-04, Mahima Trinity Mall, Swez Farm, Jaipur-302020 (Rajasthan)', W / 2, 814, 6.1, font, C.muted);
  center('Branch Office: D-05, TCC, Satellite, Ahmedabad-380015 (Gujarat)', W / 2, 824, 6.1, font, C.muted);
  center('www.panacheevents.in  |  sales@panacheevents.in', W / 2, 834, 6.2, bold, C.indigo);

  return await doc.save();
}
