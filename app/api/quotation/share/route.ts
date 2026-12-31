import { NextRequest, NextResponse } from 'next/server';
import { requireSession } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { ENV } from '@/lib/env';
import { fetchScopedLeads, normalizeLeadKey } from '@/lib/rpc/leads';
import { getConfig } from '@/lib/config';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const fail=(message:string,status:number)=>NextResponse.json({success:false,message},{status});

async function getShareableLead(sb:any, session:any, leadId:string) {
 const scoped=await fetchScopedLeads(session);
 const visible=scoped.get(normalizeLeadKey(leadId))||scoped.get(leadId);
 if(visible)return visible;
 const {data:lead}=await sb.from('leads').select('lead_id,assigned_name,contact,email,customer_name').eq('lead_id',leadId).maybeSingle();
 const allowed=String(await getConfig('share_quotation_allowed_assignee')||'indu hada').trim().toLowerCase();
 if(lead&&String(lead.assigned_name||'').trim().toLowerCase()===allowed)return lead;
 return null;
}

export async function GET(req:NextRequest){
 const s=await requireSession(req); if(!s)return fail('Session expired.',401);
 const id=req.nextUrl.searchParams.get('quotationId')||''; if(!id)return fail('Quotation ID required.',400);
 const sb=supabaseAdmin(); const {data:q}=await sb.from('quotations').select('id,lead_id,pdf_url,storage_path,quotation_no,customer_name').eq('id',id).maybeSingle(); if(!q)return fail('Quotation not found.',404);
 const lead=await getShareableLead(sb,s,String(q.lead_id||'')); if(!lead)return fail('Access denied.',403);
 const {data:contact}=await sb.from('leads').select('email,contact,customer_name').eq('lead_id',q.lead_id).maybeSingle();
 let pdfUrl=q.pdf_url||'';
 if(q.storage_path){const {data:signed,error:signedError}=await sb.storage.from(ENV.QUOTATIONS_BUCKET).createSignedUrl(q.storage_path,7*24*60*60);if(signedError||!signed?.signedUrl)return fail('Could not prepare the latest quotation PDF link.',500);pdfUrl=signed.signedUrl;}
 const {data,error}=await sb.from('quotation_sharing_history').select('method,recipient,status,error_details,sent_by_email,created_at,delivered_at,provider_message_id').eq('quotation_id',id).order('created_at',{ascending:false}).limit(100);
 if(error)return fail('Could not load sharing history.',500); return NextResponse.json({success:true,history:data||[],recipientEmail:contact?.email||'',recipientMobile:contact?.contact||'',clientName:contact?.customer_name||q.customer_name||'',quotationNo:q.quotation_no||q.id,pdfUrl});
}
export async function POST(req:NextRequest){
 const s=await requireSession(req); if(!s)return fail('Session expired.',401);
 let b:any;try{b=await req.json()}catch{return fail('Invalid request.',400)}
 const id=String(b.quotationId||''),method=String(b.method||''),key=String(b.idempotencyKey||'');
 if(!id||!['email','whatsapp'].includes(method)||!/^[a-z0-9-]{12,100}$/i.test(key))return fail('Invalid sharing request.',400);
 const sb=supabaseAdmin(); const {data:q}=await sb.from('quotations').select('*').eq('id',id).maybeSingle();if(!q)return fail('Quotation not found.',404);
 const lead=await getShareableLead(sb,s,String(q.lead_id||''));if(!lead)return fail('Access denied.',403);
 const {data:leadContact}=await sb.from('leads').select('email,contact').eq('lead_id',q.lead_id).maybeSingle();
 const recipient=method==='email'?String(leadContact?.email||'').trim():String(leadContact?.contact||lead.contact||q.mobile||'').replace(/[^0-9]/g,'');
 if(!recipient)return fail(method==='email'?'Registered client email missing in Lead Details.':'Client WhatsApp/mobile missing in Lead Details.',400);
 const {data:dup}=await sb.from('quotation_sharing_history').select('id').eq('idempotency_key',key).maybeSingle();if(dup)return fail('Duplicate request blocked. Check Sharing History.',409);
 const {data:recent}=await sb.from('quotation_sharing_history').select('id').eq('quotation_id',id).eq('method',method).eq('recipient',recipient).in('status',['pending','sent','delivered','read']).gte('created_at',new Date(Date.now()-120000).toISOString()).limit(1);if(recent?.length)return fail('Recent send detected. Check Sharing History before retrying.',409);
 const {data:log,error:le}=await sb.from('quotation_sharing_history').insert({quotation_id:id,lead_id:q.lead_id,lead_name:q.customer_name||'',quotation_no:q.quotation_no||id,method,recipient,status:'pending',idempotency_key:key,sent_by:s.userId,sent_by_email:s.email,error_details:b.manual===true?'Manual compose opened; CRM cannot verify whether the user completed sending.':null}).select('id').single();if(le||!log)return fail('Could not create audit record.',500);
 if(b.manual===true)return NextResponse.json({success:true,manual:true,message:'Manual '+method+' draft prepared. Please review the recipient and press Send in your email/WhatsApp app.',recipient,pdfUrl:q.storage_path?undefined:q.pdf_url||undefined});
 if(method==='email'&&(!ENV.RESEND_API_KEY||!ENV.QUOTATION_FROM_EMAIL))return fail('Email is not configured. Add RESEND_API_KEY and QUOTATION_FROM_EMAIL in Vercel Production.',503);
 if(method==='whatsapp'&&(!ENV.WHATSAPP_ACCESS_TOKEN||!ENV.WHATSAPP_PHONE_NUMBER_ID))return fail('WhatsApp Business API is not configured in Vercel Production.',503);
 try{
  let bytes:Buffer;
  if(q.storage_path){
   const {data:file,error}=await sb.storage.from(ENV.QUOTATIONS_BUCKET).download(q.storage_path);
   if(error||!file)throw new Error('Could not retrieve quotation PDF from Supabase Storage.');
   bytes=Buffer.from(await file.arrayBuffer());
  }else if(q.pdf_url){
   // Historical quotations may still point to a Google Drive PDF. Only allow
   // the known Drive host and extract a file ID; never fetch arbitrary URLs.
   let driveUrl:URL;
   try{driveUrl=new URL(q.pdf_url)}catch{throw new Error('Stored quotation PDF link is invalid.')}
   if(!['drive.google.com','www.drive.google.com'].includes(driveUrl.hostname))throw new Error('Historical PDF link host is not supported.');
   const fileId=driveUrl.pathname.match(/\/file\/d\/([^/]+)/)?.[1]||driveUrl.searchParams.get('id');
   if(!fileId)throw new Error('Could not identify the historical Google Drive PDF.');
   const driveRes=await fetch('https://drive.google.com/uc?export=download&id='+encodeURIComponent(fileId),{redirect:'follow'});
   if(!driveRes.ok)throw new Error('Could not download the historical PDF from Google Drive. Check that the file is shared for access.');
   bytes=Buffer.from(await driveRes.arrayBuffer());
   if(bytes.subarray(0,5).toString()!=='%PDF-')throw new Error('Google Drive did not return a PDF. Check file access or download restrictions.');
  }else throw new Error('Quotation PDF is unavailable. Regenerate this quotation before sharing.');
  const filename=('Quotation-'+(q.quotation_no||id)).replace(/[^a-z0-9._-]/gi,'-')+'.pdf';let providerId='';
  if(method==='email'){
   const extra=b.additionalAttachments;
   if(extra!==undefined&&!Array.isArray(extra))throw new Error('Additional attachments must be a PDF file list.');
   const extraFiles:Array<{filename:string;content:string}>=[];
   let extraBytes=0;
   for(const item of (extra||[])){
    const name=String(item?.filename||'').trim();
    const content=String(item?.content||'');
    if(!name||!name.toLowerCase().endsWith('.pdf')||!/^[A-Za-z0-9+/]*={0,2}$/.test(content))throw new Error('Only valid PDF attachments are allowed.');
    const fileBytes=Buffer.from(content,'base64');
    if(fileBytes.subarray(0,5).toString()!=='%PDF-')throw new Error('Attachment '+name+' is not a valid PDF file.');
    extraBytes+=fileBytes.length;
    if(extraBytes>3*1024*1024)throw new Error('Additional PDF attachments must be 3 MB or smaller in total.');
    extraFiles.push({filename:name.replace(/[^a-z0-9._-]/gi,'_'),content:fileBytes.toString('base64')});
   }
   const res=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+ENV.RESEND_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({from:ENV.QUOTATION_FROM_EMAIL,to:[recipient],subject:String(b.subject||'Quotation - Panache Events'),text:String(b.body||'Please find attached your quotation from Panache Events.'),attachments:[{filename,content:bytes.toString('base64')},...extraFiles]})});
   const data:any=await res.json().catch(()=>({}));if(!res.ok)throw new Error(data.message||'Email provider error '+res.status);providerId=data.id||'';
  }else{
   const base='https://graph.facebook.com/'+ENV.WHATSAPP_GRAPH_VERSION;
   const form=new FormData();form.append('messaging_product','whatsapp');form.append('type','application/pdf');form.append('file',new Blob([Uint8Array.from(bytes)],{type:'application/pdf'}),filename);
   const upload=await fetch(base+'/'+ENV.WHATSAPP_PHONE_NUMBER_ID+'/media',{method:'POST',headers:{Authorization:'Bearer '+ENV.WHATSAPP_ACCESS_TOKEN},body:form});const up:any=await upload.json().catch(()=>({}));if(!upload.ok||!up.id)throw new Error(up.error?.message||'WhatsApp upload failed.');
   const send=await fetch(base+'/'+ENV.WHATSAPP_PHONE_NUMBER_ID+'/messages',{method:'POST',headers:{Authorization:'Bearer '+ENV.WHATSAPP_ACCESS_TOKEN,'Content-Type':'application/json'},body:JSON.stringify({messaging_product:'whatsapp',to:recipient,type:'document',document:{id:up.id,filename,caption:String(b.body||'Please find attached your quotation from Panache Events.').slice(0,1024)}})});const out:any=await send.json().catch(()=>({}));if(!send.ok)throw new Error(out.error?.message||'WhatsApp send failed.');providerId=out.messages?.[0]?.id||'';
  }
  await sb.from('quotation_sharing_history').update({status:'sent',provider_message_id:providerId||null}).eq('id',log.id);
  return NextResponse.json({success:true,message:'Quotation submitted to '+method+' provider.',providerMessageId:providerId});
 }catch(e:any){const message=String(e?.message||'Delivery failed.').slice(0,900);await sb.from('quotation_sharing_history').update({status:'failed',error_details:message}).eq('id',log.id);return fail(message,502)}
}