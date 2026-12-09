import { NextRequest } from 'next/server';
import { supabaseAdmin, fetchAll } from '../supabase';
import { requireSession, Session, AUTH_EXPIRED, visibleOwnerNames, isManagementSession } from '../auth';
import { SPECIAL_EMAILS, VALID_STATUSES, audit } from '../config';
import { todayKey } from '../ist';
import { classifyFollow } from '../follow-class';
import { toClientLead, normalizeLeadKey, safeStatus } from './leads';
import { enqueueSheetSync } from '../outbox';

async function canAccessLead(sb: any, s: Session, leadId: string, managementOverride = false): Promise<boolean> {
  let q = sb.from('lead_current').select('lead_id').eq('lead_id', String(leadId || '').trim());
  const scoped = managementOverride && isManagementSession(s) ? null : scopeOr(s);
  if (scoped) q = q.or(scoped);
  const { data, error } = await q.maybeSingle();
  return !error && !!data;
}

function scopeOr(s: Session): string | null {
  const email = s.email.toLowerCase();
  const role = (s.role || '').toLowerCase();
  if (['admin', 'super_admin', 'superadmin'].includes(role) || email === SPECIAL_EMAILS.director || email === SPECIAL_EMAILS.purchase) return null;
  if (email === SPECIAL_EMAILS.corporatesales || email === 'info@panacheevents.in') return 'assigned_name.eq.Indu Hada';
  const owners = visibleOwnerNames(s).map((o) => o.toLowerCase());
  if (!owners.length) return 'assigned_name.eq.__NONE__';
  return owners.map((o) => `assigned_name.ilike.${o}`).join(',');
}

export async function handleGetLeadsWithFollowUpData(req: NextRequest, args: any[]) {
  const s = await requireSession(req);
  if (!s) return AUTH_EXPIRED;
  const o = args[0] || {};
  const sb = supabaseAdmin();
  const PAGE_MAX = 200;
  const page = Math.max(1, Number(o.page) || 1);
  const pageSize = Math.min(PAGE_MAX, Math.max(1, Number(o.pageSize) || 25));

  let q = sb.from('lead_current').select('*', { count: 'exact' });
  const scoped = scopeOr(s);
  if (scoped) q = q.or(scoped);
  if (o.fromDate) q = q.gte('lead_date', o.fromDate);
  if (o.toDate) q = q.lte('lead_date', o.toDate);
  const search = String(o.search || '').trim().toLowerCase();
  if (search) q = q.or(`lead_id.ilike.%${search}%,customer_name.ilike.%${search}%,contact.ilike.%${search}%`);
  if (o.city) q = q.eq('city', o.city);
  if (o.leadSource) q = q.eq('lead_source', o.leadSource);
  if (o.assignedName) q = q.eq('assigned_name', o.assignedName);
  if (o.leadStatus) q = q.eq('current_status', o.leadStatus);

  const sortKeyMap: Record<string, string> = {
    date: 'lead_date', customerName: 'customer_name', leadId: 'lead_id',
    leadStatus: 'current_status', assignedName: 'assigned_name', city: 'city', leadSource: 'lead_source',
  };
  const dbSort = sortKeyMap[o.sortKey || 'date'] || 'lead_date';
  q = q.order(dbSort, { ascending: o.sortDir === 'asc', nullsFirst: false }).order('lead_id', { ascending: true });
  q = q.range((page - 1) * pageSize, page * pageSize - 1);

  const { data, count, error } = await q;
  if (error) return { success: false, code: 'SERVER_ERROR', message: 'Failed to load leads.' };

  // filterOptions computed from the FULL scoped set (like GAS), not just the page.
  const scoped2 = scopeOr(s);
  const { data: fdata } = await fetchAll(() => {
    let fq = sb.from('lead_current').select('city,lead_source,assigned_name,current_status');
    if (scoped2) fq = fq.or(scoped2);
    return fq;
  });
  const cities: Record<string, boolean> = {}, sources: Record<string, boolean> = {}, assignees: Record<string, boolean> = {}, statuses: Record<string, boolean> = {};
  (fdata || []).forEach((l: any) => {
    if (l.city) cities[l.city] = true;
    if (l.lead_source) sources[l.lead_source] = true;
    if (l.assigned_name && l.assigned_name.trim() !== '') assignees[l.assigned_name] = true;
    statuses[l.current_status || 'New'] = true;
  });

  // All quotations per lead on this page -> each link opens the saved PDF through a fresh signed URL.
  const quotesByLead: Record<string, Array<{ id: string; url: string; createdAt: string }>> = {};
  const pageLeadIds = Array.from(new Set((data || []).map((l: any) => l.lead_id).filter(Boolean)));
  if (pageLeadIds.length) {
    const { data: qrows } = await sb.from('quotations').select('id, lead_id, created_at').in('lead_id', pageLeadIds).order('created_at', { ascending: false });
    for (const q of qrows || []) {
      if (!quotesByLead[q.lead_id]) quotesByLead[q.lead_id] = [];
      quotesByLead[q.lead_id].push({
        id: q.id,
        url: '/api/quotation/' + q.id,
        createdAt: q.created_at || '',
      });
    }
  }

  return {
    success: true, total: count || 0, page, pageSize,
    leads: (data || []).map((l: any) => ({ ...toClientLead(l), quotations: quotesByLead[l.lead_id] || [], quotationUrl: (quotesByLead[l.lead_id] || [])[0]?.url || '' })),
    filterOptions: {
      cities: Object.keys(cities).sort(), sources: Object.keys(sources).sort(),
      assignees: Object.keys(assignees).sort(), statuses: Object.keys(statuses).sort(),
    },
    userRole: s.role, userEmail: s.email, userName: s.name,
  };
}

export async function handleGetFollowUpsData(req: NextRequest, args: any[]) {
  const s = await requireSession(req);
  if (!s) return AUTH_EXPIRED;
  const o = args[0] || {};
  const sb = supabaseAdmin();
  const page = Math.max(1, Number(o.page) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(o.pageSize) || 25));

  // latest follow-up per lead via DISTINCT ON view
  const { data: allFu } = await fetchAll(() =>
    sb.from('follow_ups').select('lead_id, follow_date, follow_time, remark, lead_status, next_follow_date, next_follow_time, created_at')
      .order('lead_id').order('follow_date', { ascending: false }).order('follow_time', { ascending: false }).order('created_at', { ascending: false }));
  const latestByLead = new Map<string, any>();
  (allFu || []).forEach((r: any) => {
    const k = normalizeLeadKey(r.lead_id);
    if (!latestByLead.has(k)) latestByLead.set(k, r);
  });
  const latestRows = Array.from(latestByLead.values());

  // map lead rows for scope + enrichment
  const scopedLeadFilter = scopeOr(s);
  const { data: leadRows } = await fetchAll(() => {
    let leadQ = sb.from('lead_current').select('*');
    if (scopedLeadFilter) leadQ = leadQ.or(scopedLeadFilter);
    return leadQ;
  });
  const leadByKey = new Map<string, any>();
  (leadRows || []).forEach((l: any) => {
    leadByKey.set(normalizeLeadKey(l.lead_id), l);
    leadByKey.set(String(l.lead_id || '').trim(), l);
  });
  const privileged = ['admin', 'manager'].includes((s.role || '').toLowerCase()) ||
    [SPECIAL_EMAILS.director, SPECIAL_EMAILS.purchase, SPECIAL_EMAILS.corporatesales].includes(s.email.toLowerCase());
  const scopedLeadKeys = new Set((leadRows || []).map((l: any) => normalizeLeadKey(l.lead_id)));

  let records = latestRows
    .filter((r: any) => privileged || scopedLeadKeys.has(normalizeLeadKey(r.lead_id)))
    .filter((r: any) => (!o.fromDate || r.follow_date >= o.fromDate) && (!o.toDate || r.follow_date <= o.toDate))
    .filter((r: any) => (!o.leadStatus || (r.lead_status || 'New') === o.leadStatus))
    .filter((r: any) => {
      if (!o.followStatus) return true;
      const fc = classifyFollow(r.lead_status, r.next_follow_date, r.follow_date, todayKey());
      if (['overdue', 'today', 'upcoming', 'none', 'followed'].includes(o.followStatus)) return fc === o.followStatus;
      return true;
    });

  const search = String(o.search || '').trim().toLowerCase();
  if (search) {
    records = records.filter((r: any) => {
      const lead = leadByKey.get(normalizeLeadKey(r.lead_id)) || {};
      return ((r.lead_id || '') + ' ' + (r.remark || '') + ' ' + (r.lead_status || 'New') + ' ' + (lead.customer_name || '')).toLowerCase().includes(search);
    });
  }
  if (o.assignedName) records = records.filter((r: any) => (leadByKey.get(normalizeLeadKey(r.lead_id)) || {}).assigned_name === o.assignedName);
  if (o.leadSource) records = records.filter((r: any) => (leadByKey.get(normalizeLeadKey(r.lead_id)) || {}).lead_source === o.leadSource);

  const sortKey = o.sortKey || 'followDate';
  const sortDir = o.sortDir === 'asc' ? 1 : -1;
  const dbField: Record<string, string> = { followDate: 'follow_date', followTime: 'follow_time', leadStatus: 'lead_status', leadNo: 'lead_id' };
  const field = dbField[sortKey] || 'follow_date';
  records.sort((a: any, b: any) => {
    const av = a[field] || '', bv = b[field] || '';
    return av < bv ? -1 * sortDir : av > bv ? 1 * sortDir : 0;
  });

  const total = records.length;
  const start = (page - 1) * pageSize;
  const pageRecords = records.slice(start, start + pageSize).map((r: any) => {
    const lead = leadByKey.get(normalizeLeadKey(r.lead_id));
    return {
      leadNo: r.lead_id, followDate: r.follow_date || '', followTime: r.follow_time || '',
      remark: r.remark || '', leadStatus: r.lead_status || 'New',
      nextFollowDate: r.next_follow_date || '', nextFollowTime: r.next_follow_time || '',
      timestamp: r.created_at || '',
      _rowKey: 'fu-' + r.lead_id,
      lead: lead ? {
        _rowKey: (lead.source_key || 'DB') + '-' + lead.lead_id, leadId: lead.lead_id, date: lead.lead_date,
        customerName: lead.customer_name, contact: lead.contact, city: lead.city,
        clientRequirement: lead.client_requirement, detailRequirements: lead.detail_requirements,
        leadSource: lead.lead_source, assignedName: lead.assigned_name, leadStatus: lead.lead_status,
      } : null,
      customerName: lead ? (lead.customer_name || '') : '',
      contact: lead ? (lead.contact || '') : '',
      city: lead ? (lead.city || '') : '',
      date: lead ? (lead.lead_date || '') : '',
      clientRequirement: lead ? (lead.client_requirement || '') : '',
      detailRequirements: lead ? (lead.detail_requirements || '') : '',
      leadSource: lead ? (lead.lead_source || '') : '',
      assignedName: lead ? (lead.assigned_name || '') : '',
    };
  });

  const statuses: Record<string, boolean> = {}, assignees: Record<string, boolean> = {}, sources: Record<string, boolean> = {};
  (leadRows || []).forEach((l: any) => {
    if (l.assigned_name && l.assigned_name.trim() !== '') assignees[l.assigned_name] = true;
    if (l.lead_source) sources[l.lead_source] = true;
    statuses[l.lead_status || 'New'] = true;
  });
  return {
    success: true, total, page, pageSize, records: pageRecords,
    filterOptions: {
      statuses: Object.keys(statuses).sort(),
      assignees: Object.keys(assignees).sort(),
      sources: Object.keys(sources).sort(),
    },
  };
}

export async function handleSaveFollowUp(req: NextRequest, args: any[]) {
  const s = await requireSession(req);
  if (!s) return AUTH_EXPIRED;
  const p = args[0] || {};
  if (!p.leadId || !p.followDate) {
    return { success: false, code: 'VALIDATION_ERROR', message: 'Lead ID and Follow Date are required.' };
  }
  const status = safeStatus(p.leadStatus);
  const sb = supabaseAdmin();
  if (!(await canAccessLead(sb, s, String(p.leadId)))) {
    return { success: false, code: 'ACCESS_DENIED', message: 'You do not have access to this lead.' };
  }

  // Configurable rule: 'Share Quotation' status allowed only for leads assigned to
  // the configured assignee (app_config.share_quotation_allowed_assignee, default 'indu hada').
  if (status === 'Share Quotation') {
    const allowed = String(await (await import('../config')).getConfig('share_quotation_allowed_assignee') || 'indu hada');
    const sb0 = sb;
    const { data: lead } = await sb0.from('leads').select('assigned_name').eq('lead_id', p.leadId).maybeSingle();
    if (!lead || (lead.assigned_name || '').toString().trim().toLowerCase() !== allowed) {
      return { success: false, code: 'ACCESS_DENIED', message: 'Share Quotation status is allowed only for leads assigned to Indu Hada.' };
    }
  }

  const { error } = await sb.from('follow_ups').insert({
    lead_id: p.leadId,
    follow_date: p.followDate,
    follow_time: p.followTime || '',
    remark: p.remark || '',
    lead_status: status,
    next_follow_date: p.nextFollowDate || null,
    next_follow_time: p.nextFollowTime || '',
    created_by: s.userId,
  });
  if (error) {
    console.error('save_follow_up insert failed:', error.message, error.code);
    return { success: false, code: 'SERVER_ERROR', message: 'Could not save follow-up. Please check the date and try again.' };
  }
  await sb.from('leads').update({ updated_at: new Date().toISOString() }).eq('lead_id', p.leadId);
  await enqueueSheetSync('follow_ups', p.leadId + ':' + p.followDate + ':' + (p.followTime || ''), {
    leadId: p.leadId, followDate: p.followDate, followTime: p.followTime || '', remark: p.remark || '',
    leadStatus: status, nextFollowDate: p.nextFollowDate || '', nextFollowTime: p.nextFollowTime || '',
    createdBy: s.email,
  });
  // Follow-up is stored only in the follow_ups table + the 'Lead FollowUps' sheet tab (no other sheet cells are written).
  await audit({ actorEmail: s.email, action: 'save_follow_up', entity: 'follow_ups', entityId: p.leadId, detail: { status } });
  return { success: true, message: 'Follow-up saved successfully.' };
}

export async function handleGetFollowHistory(req: NextRequest, args: any[]) {
  const s = await requireSession(req);
  if (!s) return AUTH_EXPIRED;
  const leadId = args[0];
  if (!leadId) return { success: false, code: 'VALIDATION_ERROR', message: 'Lead ID is required.' };
  const sb = supabaseAdmin();
  if (!(await canAccessLead(sb, s, String(leadId)))) {
    return { success: false, code: 'ACCESS_DENIED', message: 'You do not have access to this lead.' };
  }
  const { data, error } = await sb.from('follow_ups')
    .select('lead_id, follow_date, follow_time, remark, lead_status, next_follow_date, next_follow_time, created_at')
    .eq('lead_id', leadId)
    .order('follow_date', { ascending: false })
    .order('follow_time', { ascending: false });
  if (error) return { success: false, code: 'SERVER_ERROR', message: 'Failed to load follow history.' };
  return {
    success: true,
    history: (data || []).map((r: any) => ({
      leadNo: r.lead_id, followDate: r.follow_date || '', followTime: r.follow_time || '',
      remark: r.remark || '', leadStatus: r.lead_status || 'New',
      nextFollowDate: r.next_follow_date || '', nextFollowTime: r.next_follow_time || '',
      timestamp: r.created_at || '', _rowKey: 'fu-' + r.lead_id + '-' + Math.random().toString(36).slice(2, 7),
    })),
  };
}

export async function handleGetLeadById(req: NextRequest, args: any[]) {
  const s = await requireSession(req);
  if (!s) return AUTH_EXPIRED;
  const leadId = args[0];
  if (!leadId) return { success: false, code: 'VALIDATION_ERROR', message: 'Lead ID is required.' };
  const sb = supabaseAdmin();
  const { data: found } = await sb.from('lead_current').select('*').eq('lead_id', String(leadId).trim()).maybeSingle();
  if (!found) return { success: false, code: 'NOT_FOUND', message: 'Lead not found for ID: ' + leadId };
  const scoped = scopeOr(s);
  if (scoped) {
    // verify visibility
    let vq = sb.from('lead_current').select('lead_id').eq('lead_id', String(leadId).trim());
    vq = vq.or(scoped);
    const { data: visible } = await vq.maybeSingle();
    if (!visible) return { success: false, code: 'ACCESS_DENIED', message: 'Access denied.' };
  }
  return { success: true, lead: toClientLead(found) };
}

export async function handleUpdateAssignedUser(req: NextRequest, args: any[]) {
  const s = await requireSession(req);
  if (!s) return AUTH_EXPIRED;
  const p = args[0] || {};
  if (!isManagementSession(s)) return { success: false, code: 'ACCESS_DENIED', message: 'Only authorized management can reassign leads.' };
  if (!p.leadId || !p.assignedName) {
    return { success: false, code: 'VALIDATION_ERROR', message: 'Lead ID and Assigned Name are required.' };
  }
  const newName = String(p.assignedName).trim();
  const sb = supabaseAdmin();
  const { data: users } = await sb.from('profiles').select('name, email');
  const exists = (users || []).some((u: any) =>
    (u.name || '').toLowerCase() === newName.toLowerCase() || (u.email || '').toLowerCase() === newName.toLowerCase());
  if (!exists) return { success: false, code: 'VALIDATION_ERROR', message: 'Target user "' + newName + '" does not exist in the system.' };

  const { data: lead } = await sb.from('leads').select('id, assigned_name').eq('lead_id', String(p.leadId).trim()).maybeSingle();
  if (!lead) return { success: false, code: 'NOT_FOUND', message: 'Lead not found.' };
  if (lead.assigned_name && lead.assigned_name.toLowerCase() === newName.toLowerCase()) {
    return { success: false, code: 'VALIDATION_ERROR', message: 'This lead is already assigned to ' + newName + '.' };
  }
  const { error } = await sb.from('leads').update({ assigned_name: newName, updated_at: new Date().toISOString() }).eq('id', lead.id);
  if (error) return { success: false, code: 'SERVER_ERROR', message: 'Failed to assign lead.' };
  await enqueueSheetSync('leads', p.leadId, { leadId: p.leadId, assignedName: newName }, 'upsert');
  await audit({ actorEmail: s.email, action: 'assign_lead', entity: 'leads', entityId: String(p.leadId), detail: { from: lead.assigned_name, to: newName } });
  return { success: true, message: 'Lead assigned to ' + newName + ' successfully.' };
}

export async function handleUpdateLeadStatus(req: NextRequest, args: any[]) {
  const s = await requireSession(req);
  if (!s) return AUTH_EXPIRED;
  const p = args[0] || {};
  if (!p.leadId || !p.status) return { success: false, code: 'VALIDATION_ERROR', message: 'Lead ID and Status are required.' };
  if (VALID_STATUSES.indexOf(p.status) === -1) return { success: false, code: 'VALIDATION_ERROR', message: 'Invalid status value.' };
  const sb = supabaseAdmin();
  const leadKey = String(p.leadId).trim();
  if (!(await canAccessLead(sb, s, leadKey))) return { success: false, code: 'ACCESS_DENIED', message: 'You do not have access to this lead.' };
  const { data: lead } = await sb.from('leads').select('id, base_status').eq('lead_id', leadKey).maybeSingle();
  if (!lead) return { success: false, code: 'NOT_FOUND', message: 'Lead not found.' };
  const { error } = await sb.from('leads').update({ base_status: p.status, updated_at: new Date().toISOString() }).eq('id', lead.id);
  if (error) return { success: false, code: 'SERVER_ERROR', message: 'Failed to update lead status.' };
  await enqueueSheetSync('leads', p.leadId, { leadId: p.leadId, status: p.status }, 'upsert');

  // Status changed => the pending follow-up is complete: clear its next follow-up date/time and carry the new status.
  let followUpCompleted = false;
  if ((lead.base_status || '') !== p.status) {
    const { data: latest } = await sb.from('follow_ups').select('id, next_follow_date')
      .eq('lead_id', leadKey).order('follow_date', { ascending: false }).order('follow_time', { ascending: false })
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (latest) {
      const patch: any = { lead_status: p.status };
      if (latest.next_follow_date) { patch.next_follow_date = ''; patch.next_follow_time = ''; followUpCompleted = true; }
      await sb.from('follow_ups').update(patch).eq('id', latest.id);
    }
  }
  await audit({ actorEmail: s.email, action: 'update_lead_status', entity: 'leads', entityId: leadKey, detail: { from: lead.base_status, to: p.status, followUpCompleted } });
  return { success: true, message: 'Lead status updated successfully.' + (followUpCompleted ? ' Pending follow-up marked complete.' : '') };
}

export async function handleExportLeadsCsv(req: NextRequest, args: any[]) {
  const s = await requireSession(req);
  if (!s) return AUTH_EXPIRED;
  const sb = supabaseAdmin();
  const scopedExport = scopeOr(s);
  const { data, error } = await fetchAll(() => {
    let q = sb.from('lead_current').select('*');
    if (scopedExport) q = q.or(scopedExport);
    return q;
  });
  if (error) return { success: false, code: 'SERVER_ERROR', message: 'Failed to export leads.' };
  const { toCsv } = await import('../csv');
  const headers = ['Lead ID', 'Date', 'Customer Name', 'Contact', 'City', 'Client Requirement', 'Detail Requirements', 'Lead Source', 'Assigned Name', 'Lead Status'];
  const rows = [headers].concat((data || []).map((l: any) => [
    l.lead_id, l.lead_date, l.customer_name, l.contact, l.city,
    l.client_requirement, l.detail_requirements, l.lead_source, l.assigned_name, l.lead_status,
  ]));
  await audit({ actorEmail: s.email, action: 'export_leads_csv' });
  return { success: true, csv: toCsv(rows) };
}


/** CSV import: bounded batches, role-scoped writes, and explicit upsert by Lead ID. */
export async function handleImportLeads(req: NextRequest, args: any[]) {
  const s = await requireSession(req);
  if (!s) return AUTH_EXPIRED;
  const rows = Array.isArray(args[0]) ? args[0] : [];
  if (!rows.length || rows.length > 500) return { success: false, code: 'VALIDATION_ERROR', message: 'Upload between 1 and 500 lead rows per file.' };
  const sb = supabaseAdmin();
  const privileged = ['admin', 'manager'].includes((s.role || '').toLowerCase()) ||
    [SPECIAL_EMAILS.director, SPECIAL_EMAILS.purchase].includes(s.email.toLowerCase());
  let imported = 0, updated = 0, skipped = 0;
  const errors: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] || {};
    const leadId = String(r.leadId || '').trim();
    if (!leadId) { skipped++; errors.push('Row ' + (i + 2) + ': Lead ID is required.'); continue; }
    const assigned = String(r.assignedName || '').trim();
    if (!privileged) {
      const allowed = s.email.toLowerCase() === SPECIAL_EMAILS.corporatesales
        ? assigned.toLowerCase() === 'indu hada'
        : visibleOwnerNames(s).some((n) => n.toLowerCase() === assigned.toLowerCase());
      if (!allowed) { skipped++; errors.push('Row ' + (i + 2) + ': You cannot import a lead assigned to ' + (assigned || 'blank') + '.'); continue; }
    }
    const { data: existing } = await sb.from('leads').select('id,row_key,source_key').eq('lead_id', leadId).maybeSingle();
    const patch: any = {
      lead_id: leadId, row_key: existing?.row_key || (String(r.sourceKey || 'IMPORT').trim().toUpperCase() + '-' + leadId),
      source_key: existing?.source_key || String(r.sourceKey || 'IMPORT').trim().toUpperCase(),
      lead_date: r.date || null, customer_name: String(r.customerName || '').trim(),
      contact: String(r.contact || '').trim(), city: String(r.city || '').trim(),
      client_requirement: String(r.clientRequirement || '').trim(),
      detail_requirements: String(r.detailRequirements || '').trim(),
      lead_source: String(r.leadSource || '').trim(), assigned_name: assigned,
      base_status: safeStatus(r.leadStatus), updated_at: new Date().toISOString(),
    };
    const result = existing
      ? await sb.from('leads').update(patch).eq('id', existing.id)
      : await sb.from('leads').insert(patch);
    if (result.error) { skipped++; errors.push('Row ' + (i + 2) + ': ' + result.error.message); continue; }
    if (existing) updated++; else imported++;
  }
  await audit({ actorEmail: s.email, action: 'import_leads', entity: 'leads', detail: { imported, updated, skipped } });
  return { success: true, imported, updated, skipped, errors: errors.slice(0, 30), message: 'Lead import completed.' };
}

export async function handleExportFollowUpsCsv(req: NextRequest, args: any[]) {
  const s = await requireSession(req);
  if (!s) return AUTH_EXPIRED;
  const sb = supabaseAdmin();
  const { data: fu, error } = await fetchAll(() => sb.from('follow_ups')
    .select('lead_id,follow_date,follow_time,remark,lead_status,next_follow_date,next_follow_time,created_at')
    .order('follow_date', { ascending: false }));
  if (error) return { success: false, code: 'SERVER_ERROR', message: 'Failed to export follow-ups.' };
  const scoped = scopeOr(s);
  const { data: leads } = await fetchAll(() => {
    let q = sb.from('lead_current').select('lead_id,customer_name,contact,assigned_name');
    if (scoped) q = q.or(scoped);
    return q;
  });
  const allowed = new Map((leads || []).map((l: any) => [String(l.lead_id), l]));
  const { toCsv } = await import('../csv');
  const headers = ['Lead ID','Customer Name','Contact','Assigned Name','Follow Date','Follow Time','Remark','Lead Status','Next Follow Date','Next Follow Time','Created At'];
  const rows = [headers].concat((fu || []).filter((r: any) => allowed.has(String(r.lead_id))).map((r: any) => {
    const l: any = allowed.get(String(r.lead_id));
    return [r.lead_id,l.customer_name,l.contact,l.assigned_name,r.follow_date,r.follow_time,r.remark,r.lead_status,r.next_follow_date,r.next_follow_time,r.created_at];
  }));
  await audit({ actorEmail: s.email, action: 'export_followups_csv' });
  return { success: true, csv: toCsv(rows) };
}

export async function handleImportFollowUps(req: NextRequest, args: any[]) {
  const s = await requireSession(req);
  if (!s) return AUTH_EXPIRED;
  const rows = Array.isArray(args[0]) ? args[0] : [];
  if (!rows.length || rows.length > 500) return { success: false, code: 'VALIDATION_ERROR', message: 'Upload between 1 and 500 follow-up rows per file.' };
  const sb = supabaseAdmin();
  const scoped = scopeOr(s);
  const { data: leads } = await fetchAll(() => {
    let q = sb.from('lead_current').select('lead_id,assigned_name');
    if (scoped) q = q.or(scoped);
    return q;
  });
  const allowed = new Map((leads || []).map((l: any) => [String(l.lead_id), l]));
  const inserts: any[] = [], errors: string[] = [];
  rows.forEach((r: any, i: number) => {
    const leadId = String(r.leadId || '').trim();
    if (!leadId || !r.followDate) { errors.push('Row ' + (i + 2) + ': Lead ID and Follow Date are required.'); return; }
    if (!allowed.has(leadId)) { errors.push('Row ' + (i + 2) + ': Lead not found or not accessible: ' + leadId); return; }
    inserts.push({ lead_id: leadId, follow_date: r.followDate, follow_time: r.followTime || '',
      remark: r.remark || '', lead_status: safeStatus(r.leadStatus),
      next_follow_date: r.nextFollowDate || null, next_follow_time: r.nextFollowTime || '', created_by: s.userId });
  });
  let imported = 0;
  for (let i = 0; i < inserts.length; i += 100) {
    const { error } = await sb.from('follow_ups').insert(inserts.slice(i, i + 100));
    if (error) errors.push('Database batch error: ' + error.message);
    else imported += inserts.slice(i, i + 100).length;
  }
  await audit({ actorEmail: s.email, action: 'import_followups', entity: 'follow_ups', detail: { imported, errors: errors.length } });
  return { success: true, imported, skipped: rows.length - imported, errors: errors.slice(0, 30), message: 'Follow-up import completed.' };
}
