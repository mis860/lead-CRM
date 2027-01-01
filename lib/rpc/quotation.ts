import { NextRequest } from 'next/server';
import { supabaseAdmin } from '../supabase';
import { requireSession, AUTH_EXPIRED } from '../auth';
import { getConfig, audit } from '../config';
import { ENV } from '../env';
import { buildQuotationPdf } from '../quotation-pdf';
import { enqueueSheetSync } from '../outbox';

/**
 * Server-side quotation PDF via pdf-lib (6 columns S.NO/PARTICULARS/SIZE/QTY/RATE/AMOUNT,
 * GST, grand total, customer & BDM block). Stored in the private Supabase Storage
 * bucket `quotations`, returned as a signed URL. Mirrors generateQuotation() from Code.gs
 * including the Indu Hada assignment rule and Amount = Size×Qty×Rate | Size×Rate | Qty×Rate.
 */
export async function handleGenerateQuotation(req: NextRequest, args: any[]) {
  const s = await requireSession(req);
  if (!s) return AUTH_EXPIRED;
  const p = args[0] || {};
  const leadId = (p.leadId || '').toString().trim();
  if (!leadId) {
    return { success: false, code: 'ACCESS_DENIED', message: 'Quotation generation is allowed only for leads assigned to Indu Hada.' };
  }
  const sb = supabaseAdmin();
  const { data: lead } = await sb.from('leads').select('assigned_name').eq('lead_id', leadId).maybeSingle();
  const allowed = String(await getConfig('quotation_allowed_assignee') || 'indu hada');
  if (!lead || (lead.assigned_name || '').toString().trim().toLowerCase() !== allowed) {
    return { success: false, code: 'ACCESS_DENIED', message: 'Quotation generation is allowed only for leads assigned to Indu Hada.' };
  }

  const required: [string, string][] = [
    ['customerName', 'Customer Name'], ['contactPerson', 'Contact Person'], ['mobile', 'Mobile'],
    ['location', 'Location'], ['eventDate', 'Event Date'], ['days', 'Days'],
    ['salesPerson', 'Sales Person'], ['salesPersonMobile', 'Sales Person Mobile'],
  ];
  const missing = required.filter(([k]) => !String(p[k] ?? '').trim()).map(([, label]) => label);
  if (missing.length) return { success: false, code: 'VALIDATION_ERROR', message: 'Missing required field(s): ' + missing.join(', ') };

  const itemsIn = p.items || [];
  if (!itemsIn.length) return { success: false, code: 'VALIDATION_ERROR', message: 'At least one quotation item is required.' };

  const items: any[] = [];
  let total = 0;
  for (let i = 0; i < itemsIn.length; i++) {
    const it = itemsIn[i] || {};
    const particulars = String(it.particulars || '').trim();
    const sizeRaw = it.size === undefined || it.size === null ? '' : String(it.size).trim();
    const qtyRaw = it.qty === undefined || it.qty === null ? '' : String(it.qty).trim();
    const rateRaw = it.rate === undefined || it.rate === null ? '' : String(it.rate).trim();
    if (!particulars) return { success: false, code: 'VALIDATION_ERROR', message: 'Item #' + (i + 1) + ': Particulars is required.' };
    if (!rateRaw) return { success: false, code: 'VALIDATION_ERROR', message: 'Item #' + (i + 1) + ': Rate is required.' };
    const rateNum = parseFloat(rateRaw);
    if (isNaN(rateNum) || !isFinite(rateNum) || rateNum <= 0) return { success: false, code: 'VALIDATION_ERROR', message: 'Item #' + (i + 1) + ': Rate must be a positive number.' };
    let sizeNum: number | null = null;
    if (sizeRaw !== '') { sizeNum = parseFloat(sizeRaw); if (isNaN(sizeNum) || !isFinite(sizeNum) || sizeNum < 0) return { success: false, code: 'VALIDATION_ERROR', message: 'Item #' + (i + 1) + ': Size must be a non-negative number.' }; }
    let qtyNum: number | null = null;
    if (qtyRaw !== '') { qtyNum = parseFloat(qtyRaw); if (isNaN(qtyNum) || !isFinite(qtyNum) || qtyNum < 0) return { success: false, code: 'VALIDATION_ERROR', message: 'Item #' + (i + 1) + ': Qty must be a non-negative number.' }; }
    const hasSize = sizeNum !== null && sizeNum > 0;
    const hasQty = qtyNum !== null && qtyNum > 0;
    const rateUnit = String(it.rateUnit || 'Per Sq. Ft.').trim();
    if (!['Per Sq. Ft.', 'Per Day', 'Per Month', 'Per Event'].includes(rateUnit)) return { success: false, code: 'VALIDATION_ERROR', message: 'Item #' + (i + 1) + ': Invalid rate unit.' };
    if (rateUnit === 'Per Sq. Ft.' && !hasSize) return { success: false, code: 'VALIDATION_ERROR', message: 'Item #' + (i + 1) + ': Size is required for Per Sq. Ft. rate.' };
    if (rateUnit !== 'Per Sq. Ft.' && !hasQty) return { success: false, code: 'VALIDATION_ERROR', message: 'Item #' + (i + 1) + ': Qty is required for this rate unit.' };

    // Unit-based pricing: Sq.Ft. = Area x Qty x Rate; Day/Month/Event =
    // Qty x Rate, with rental duration applied only to Day/Month units.
    const durationText = String(p.rentalDuration || p.days || '').trim();
    const durationMatch = durationText.match(/(\\d+(?:\\.\\d+)?)/);
    const durationCount = durationMatch ? Number(durationMatch[1]) : 1;
    const isDayDuration = /day/i.test(durationText);
    const isMonthDuration = /month/i.test(durationText);
    let baseAmount = rateUnit === 'Per Sq. Ft.'
      ? sizeNum! * (hasQty ? qtyNum! : 1) * rateNum
      : qtyNum! * rateNum;
    let durationMultiplier = 1;
    if (rateUnit === 'Per Day' && isDayDuration) durationMultiplier = durationCount;
    if ((rateUnit === 'Per Month' || rateUnit === 'Per Sq. Ft.') && isMonthDuration) durationMultiplier = durationCount;
    const amount = Math.round(baseAmount * durationMultiplier * 100) / 100;
    total += amount;
    items.push({ sno: i + 1, particulars, size: sizeRaw, qty: qtyRaw, rate: rateNum, rateUnit, baseAmount: Math.round(baseAmount * 100) / 100, durationMultiplier, amount });
  }
  total = Math.round(total * 100) / 100;
  let gstPercent = parseFloat(p.gstPercent);
  if (isNaN(gstPercent) || !Number.isFinite(gstPercent) || gstPercent < 0) gstPercent = 18;
  const gstAmount = Math.round(total * gstPercent) / 100;
  const grandTotal = Math.round((total + gstAmount) * 100) / 100;

  // Reserve a unique, year-wise quotation number in PostgreSQL before building the PDF.
  const { data: quotationNo, error: numberError } = await sb.rpc('next_quotation_number');
  if (numberError || !quotationNo) {
    console.error('Quotation number allocation failed:', numberError);
    return { success: false, code: 'SERVER_ERROR', message: 'Could not generate a unique quotation number. Please try again.' };
  }
  p.quotationNo = String(quotationNo);

  const fileName = 'Quotation - ' + String(p.customerName || 'Customer').replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim().substring(0, 40) + ' - ' + p.quotationNo + '.pdf';
  const storagePath = 'quotations/' + new Date().toISOString().slice(0, 10) + '/' + Date.now() + '-' + fileName.replace(/\s+/g, '-');

  try {
    const bytes = await buildQuotationPdf(p, items, total, gstPercent, gstAmount, grandTotal);
    const { error: upErr } = await sb.storage.from(ENV.QUOTATIONS_BUCKET).upload(storagePath, bytes, {
      contentType: 'application/pdf', upsert: false,
    });
    if (upErr) return { success: false, code: 'SERVER_ERROR', message: 'Failed to save PDF: ' + upErr.message };

    const { data: signed, error: signErr } = await sb.storage.from(ENV.QUOTATIONS_BUCKET).createSignedUrl(storagePath, 7 * 24 * 60 * 60);
    const pdfUrl = signed?.signedUrl || '';

    const { data: savedQuotation, error: quotationInsertError } = await sb.from('quotations').insert({
      quotation_no: p.quotationNo, lead_id: leadId, customer_name: p.customerName, contact_person: p.contactPerson,
      mobile: p.mobile, location: p.location, event_date: p.eventDate, days: p.days,
      sales_person: p.salesPerson, sales_person_mobile: p.salesPersonMobile,
      remarks: String(p.remarks || ''), work_duration: String(p.workDuration || ''), rental_duration: String(p.rentalDuration || ''),
      terms_conditions: String(p.termsConditions || ''),
      payload: { remarks: String(p.remarks || ''), workDuration: String(p.workDuration || ''), rentalDuration: String(p.rentalDuration || ''), termsConditions: String(p.termsConditions || ''), clientRequirement: String(p.clientRequirement || ''), detailRequirements: String(p.detailRequirements || '') },
      items, total, gst_percent: gstPercent, gst_amount: gstAmount, grand_total: grandTotal,
      generated_by: s.email, storage_path: storagePath, pdf_url: pdfUrl, status: 'Hot Lead',
    }).select('id,quotation_no').single();
    if (quotationInsertError || !savedQuotation?.id) {
      console.error('Quotation record insert failed:', quotationInsertError);
      return { success: false, code: 'SERVER_ERROR', message: 'PDF was created but its quotation record could not be saved to the lead.' };
    }
    // Permanent in-app URL; the endpoint creates a fresh short-lived PDF URL on every click.
    const quotationUrl = '/api/quotation/' + encodeURIComponent(savedQuotation.id);
    // follow-up auto-saved as Hot Lead (same as GAS flow)
    const today = new Date().toISOString().slice(0, 10);
    const fuTime = new Date().toTimeString().slice(0, 5);
    await sb.from('follow_ups').insert({
      lead_id: leadId, follow_date: today, follow_time: fuTime,
      remark: 'Quotation generated', lead_status: 'Hot Lead', created_by: s.email,
    });
    // Mirror to Google Sheets: follow-up -> 'Lead FollowUps', quotation -> 'Quotations'.
    await enqueueSheetSync('follow_ups', leadId + ':' + today + ':' + fuTime, {
      leadId, followDate: today, followTime: fuTime, remark: 'Quotation generated', leadStatus: 'Hot Lead',
      nextFollowDate: '', nextFollowTime: '', createdBy: s.email,
    });
    await enqueueSheetSync('quotations', leadId + ':' + storagePath, {
      leadId, quotationNo: savedQuotation.quotation_no || p.quotationNo, customerName: p.customerName || '', contactPerson: p.contactPerson || '', mobile: p.mobile || '',
      location: p.location || '', eventDate: p.eventDate || '', days: p.days || '',
      salesPerson: p.salesPerson || '', salesPersonMobile: p.salesPersonMobile || '',
      remarks: String(p.remarks || ''), workDuration: String(p.workDuration || ''), rentalDuration: String(p.rentalDuration || ''), termsConditions: String(p.termsConditions || ''),
      items, total, gstPercent, gstAmount, grandTotal, status: 'Hot Lead', generatedBy: s.email, storagePath, pdfUrl,
    });
    await audit({ actorEmail: s.email, action: 'generate_quotation', entity: 'quotations', entityId: leadId });
    return { success: true, message: 'Quotation generated successfully.', quotationNo: savedQuotation.quotation_no || p.quotationNo, pdfUrl, pdfViewUrl: quotationUrl + '?format=pdf', quotationUrl, htmlUrl: quotationUrl, quotationId: savedQuotation.id, pdfId: storagePath, fileName, total, gstPercent, gstAmount, grandTotal };
  } catch (e: any) {
    return { success: false, code: 'SERVER_ERROR', message: 'Quotation generation failed: ' + (e?.message || 'unknown') };
  }
}
