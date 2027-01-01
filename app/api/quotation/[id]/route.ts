import { NextRequest, NextResponse } from 'next/server';
import { requireSession } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { ENV } from '@/lib/env';
import { buildQuotationPdf } from '@/lib/quotation-pdf';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const money = (v: unknown) => Number(v || 0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
const dateText = (v: unknown) => { if(!v) return '—'; const d=new Date(String(v)); return Number.isNaN(d.getTime())?String(v):d.toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'}); };

function quotationHtml(q:any) {
 const p=q.payload||{}, items=Array.isArray(q.items)?q.items:[];
 const rows=items.map((it:any,i:number)=>'<tr><td class="c">'+esc(it.sno||i+1)+'</td><td><b>'+esc(it.particulars||'—')+'</b></td><td class="c">'+esc(it.size||'—')+'</td><td class="c">'+esc(it.qty||'—')+'</td><td class="r">'+money(it.rate)+'</td><td class="c">'+esc(it.rateUnit||'Per Sq. Ft.')+'</td><td class="r amount">₹ '+money(it.amount)+'</td></tr>').join('');
 const terms=String(q.terms_conditions||p.termsConditions||'').trim(), remarks=String(q.remarks||p.remarks||'').trim();
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Quotation ${esc(q.quotation_no)} | Panache Events</title><style>
 *{box-sizing:border-box}body{margin:0;background:#eef1f7;color:#182235;font:14px/1.5 Arial,sans-serif}.tools{max-width:1000px;margin:20px auto 12px;display:flex;justify-content:flex-end;gap:10px;padding:0 24px}.btn{border:0;border-radius:8px;padding:11px 17px;background:#4338ca;color:white;font-weight:bold;cursor:pointer}.btn.alt{background:white;color:#182235;border:1px solid #dce2ed}.paper{max-width:1000px;margin:0 auto 32px;background:#fff;padding:42px 48px;box-shadow:0 12px 40px #17203318}.brand{display:flex;justify-content:space-between;align-items:center;border-bottom:3px solid #4338ca;padding-bottom:20px}.logo{font-size:28px;font-weight:900;letter-spacing:2px;color:#3730a3}.tag{font-size:10px;letter-spacing:3px;color:#64748b;font-weight:bold}.contact{text-align:right;color:#64748b;font-size:12px}.heading{display:flex;justify-content:space-between;align-items:center;margin:26px 0 18px}h1{font-size:24px;letter-spacing:3px;margin:0}.number{padding:10px 14px;background:#f2f2ff;border:1px solid #dfe1ff;border-radius:8px;color:#3730a3;font-weight:bold}.meta{display:grid;grid-template-columns:1fr 1fr;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;margin-bottom:26px}.panel{padding:17px 20px}.panel+ .panel{border-left:1px solid #e2e8f0;background:#fcfcff}.label{font-size:11px;letter-spacing:1.4px;color:#4338ca;font-weight:bold;margin-bottom:10px}.field{display:grid;grid-template-columns:120px 1fr;gap:8px;padding:4px 0;font-size:12px}.field span{color:#64748b}h2{font-size:13px;letter-spacing:1.3px;color:#4338ca;margin:0 0 12px}table{width:100%;border-collapse:collapse;font-size:12px}thead{background:#29256f;color:white}th{padding:11px 8px;text-align:left;font-size:10px;letter-spacing:.4px}td{padding:11px 8px;border-bottom:1px solid #e2e8f0;vertical-align:top}tbody tr:nth-child(even){background:#fafaff}.c{text-align:center}.r{text-align:right;white-space:nowrap}.amount{font-weight:bold}.totals-wrap{display:flex;justify-content:flex-end;margin:20px 0 26px}.totals{width:340px;border:1px solid #e2e8f0;border-radius:9px;overflow:hidden}.tr{display:flex;justify-content:space-between;padding:10px 14px;border-bottom:1px solid #e2e8f0}.grand{background:#f2f2ff;color:#3730a3;font-size:16px;font-weight:900;border:0}.notes{border-top:1px solid #e2e8f0;padding-top:16px;margin-top:17px}.notes p{white-space:pre-wrap;font-size:11px;color:#3f4b5e;margin:4px 0}.sign{display:flex;justify-content:space-between;align-items:flex-end;border:1px solid #e2e8f0;border-radius:9px;padding:18px 20px;margin-top:24px;background:#fcfcff}.sign small{display:block;color:#64748b;margin-top:4px}.siglabel{font-size:10px;letter-spacing:1.2px;color:#94a3b8;font-weight:bold}footer{text-align:center;border-top:2px solid #4338ca;padding-top:13px;margin-top:28px;color:#64748b;font-size:10px}footer b{color:#3730a3}@media(max-width:650px){.paper{padding:22px 14px;margin:0 8px 20px}.meta{grid-template-columns:1fr}.panel+.panel{border-left:0;border-top:1px solid #e2e8f0}.brand{align-items:flex-start;flex-direction:column;gap:8px}.contact{text-align:left}table{font-size:10px}th,td{padding:7px 4px}.field{grid-template-columns:105px 1fr}}@page{size:A4;margin:12mm}@media print{body{background:white}.tools{display:none}.paper{margin:0;padding:0;max-width:none;box-shadow:none}thead{print-color-adjust:exact;-webkit-print-color-adjust:exact}.sign,footer{break-inside:avoid}}
 </style></head><body><div class="tools"><button class="btn alt" onclick="history.back()">Back</button><button class="btn" onclick="window.print()">Print / Save as PDF</button></div><main class="paper">
 <header class="brand"><div><div class="logo">PANACHE EVENTS</div><div class="tag">EXPERIENCES THAT INSPIRE</div></div><div class="contact"><b>Event Solutions &amp; Production</b><br>www.panacheevents.in<br>sales@panacheevents.in</div></header>
 <div class="heading"><h1>QUOTATION</h1><div class="number">Quotation No. ${esc(q.quotation_no||'—')}</div></div>
 <section class="meta"><div class="panel"><div class="label">QUOTATION TO</div><div class="field"><span>Customer Name</span><b>${esc(q.customer_name)}</b></div><div class="field"><span>Contact Person</span><b>${esc(q.contact_person)}</b></div><div class="field"><span>Mobile No.</span><b>${esc(q.mobile)}</b></div><div class="field"><span>Location</span><b>${esc(q.location)}</b></div></div>
 <div class="panel"><div class="label">QUOTATION DETAILS</div><div class="field"><span>Quotation Date</span><b>${dateText(q.created_at)}</b></div><div class="field"><span>Event Date</span><b>${dateText(q.event_date)}</b></div><div class="field"><span>Event Days</span><b>${esc(q.days)}</b></div><div class="field"><span>Work Duration</span><b>${esc(q.work_duration||p.workDuration||'—')}</b></div><div class="field"><span>Rental Duration</span><b>${esc(q.rental_duration||p.rentalDuration||'—')}</b></div><div class="field"><span>Prepared By</span><b>${esc(q.sales_person)}</b></div></div></section>
 <section><h2>QUOTATION ITEMS</h2><table><thead><tr><th>S.NO</th><th>PARTICULARS</th><th class="c">SIZE (SQFT)</th><th class="c">QTY</th><th class="r">RATE</th><th class="c">UNIT</th><th class="r">AMOUNT</th></tr></thead><tbody>${rows||'<tr><td colspan="7" class="c">No item details available</td></tr>'}</tbody></table></section>
 <div class="totals-wrap"><div class="totals"><div class="tr"><span>Subtotal</span><b>₹ ${money(q.total)}</b></div><div class="tr"><span>GST (${esc(q.gst_percent)}%)</span><b>₹ ${money(q.gst_amount)}</b></div><div class="tr grand"><span>GRAND TOTAL</span><span>₹ ${money(q.grand_total)}</span></div></div></div>
 ${terms?'<section class="notes"><h2>TERMS &amp; CONDITIONS</h2><p>'+esc(terms)+'</p></section>':''}${remarks?'<section class="notes"><h2>REMARKS</h2><p>'+esc(remarks)+'</p></section>':''}
 <section class="sign"><div><b>${esc(q.sales_person)}</b><small>Sr. Business Development Manager<br>Mobile: ${esc(q.sales_person_mobile)}</small></div><div class="siglabel">FOR PANACHE EVENTS · AUTHORISED SIGNATORY</div></section>
 <footer><b>Head Office:</b> 4F-04, Mahima Trinity Mall, Swez Farm, Jaipur-302020 (Rajasthan)<br><b>Branch Office:</b> D-05, TCC, Satellite, Ahmedabad-380015 (Gujarat)<br>www.panacheevents.in &nbsp; | &nbsp; sales@panacheevents.in</footer></main></body></html>`;
}

export async function GET(req:NextRequest,{params}:{params:{id:string}}){
 const session=await requireSession(req); if(!session)return new NextResponse('Session expired. Please log in again.',{status:401});
 const sb=supabaseAdmin(); const {data:q}=await sb.from('quotations').select('*').eq('id',params.id).maybeSingle();
 if(!q)return new NextResponse('Quotation not found.',{status:404});
 const format=req.nextUrl.searchParams.get('format')||'pdf', download=req.nextUrl.searchParams.get('download')==='1';
 if(format==='html'&&!download)return new NextResponse(quotationHtml(q),{status:200,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
 // Always rebuild the PDF from the current Panache template, including historical
 // quotations whose stored file was created with the previous layout or in Drive.
 if(format==='pdf'||download){
  const p=q.payload||{};
  const pdfPayload={
   customerName:q.customer_name||p.customerName||'',
   contactPerson:q.contact_person||p.contactPerson||'',
   mobile:q.mobile||p.mobile||'',
   location:q.location||p.location||'',
   eventDate:q.event_date||p.eventDate||'',
   quotationDate:dateText(q.created_at),
   validity:p.validity||'30 Days',
   days:q.days||p.days||'',
   salesPerson:q.sales_person||p.salesPerson||'',
   salesPersonMobile:q.sales_person_mobile||p.salesPersonMobile||'',
   quotationNo:q.quotation_no||p.quotationNo||'',
   remarks:q.remarks??p.remarks??'',
   workDuration:q.work_duration??p.workDuration??'',
   rentalDuration:q.rental_duration??p.rentalDuration??'',
   termsConditions:q.terms_conditions??p.termsConditions??'',
  };
  const items=Array.isArray(q.items)?q.items:[];
  const total=Number(q.total||0),gstPercent=Number(q.gst_percent??18),gstAmount=Number(q.gst_amount||0),grandTotal=Number(q.grand_total||0);
  try{
   const bytes=await buildQuotationPdf(pdfPayload,items,total,gstPercent,gstAmount,grandTotal);
   const safeNo=String(q.quotation_no||q.lead_id||q.id).replace(/[^a-z0-9._-]/gi,'-');
   return new NextResponse(Buffer.from(bytes) as any,{status:200,headers:{'Content-Type':'application/pdf','Content-Disposition':(download?'attachment':'inline')+'; filename="Quotation-'+safeNo+'.pdf"','Cache-Control':'private, no-store'}});
  }catch(e){
   console.error('Historical quotation PDF regeneration failed:',e);
   return new NextResponse('Could not regenerate quotation PDF.',{status:500});
  }
 }
 if(!q.storage_path){
  if(!q.pdf_url||!/^https?:\/\//i.test(q.pdf_url))return new NextResponse('Quotation file not available.',{status:404});
  const match=q.pdf_url.match(/\/d\/([\w-]+)/)||q.pdf_url.match(/[?&]id=([\w-]+)/);
  if(match){try{const {getAccessToken}=await import('@/lib/sheets');const token=await getAccessToken();const r=await fetch('https://www.googleapis.com/drive/v3/files/'+match[1]+'?alt=media&supportsAllDrives=true',{headers:{Authorization:'Bearer '+token},cache:'no-store'});if(r.ok)return new NextResponse(r.body,{status:200,headers:{'Content-Type':r.headers.get('content-type')||'application/pdf','Content-Disposition':(download?'attachment':'inline')+'; filename="Quotation-'+q.lead_id+'.pdf"','Cache-Control':'private, no-store'}});}catch(_){}}
  return NextResponse.redirect(q.pdf_url,302);
 }
 const {data:file,error}=await supabaseAdmin().storage.from(ENV.QUOTATIONS_BUCKET).download(q.storage_path);
 if(error||!file)return new NextResponse('Could not open quotation PDF.',{status:500});
 return new NextResponse(new Uint8Array(await file.arrayBuffer()),{status:200,headers:{'Content-Type':'application/pdf','Content-Disposition':(download?'attachment':'inline')+'; filename="Quotation-'+q.lead_id+'.pdf"','Cache-Control':'private, no-store'}});
}