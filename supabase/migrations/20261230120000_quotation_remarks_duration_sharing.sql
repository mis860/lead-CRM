-- Safe additive migration for quotation metadata and communication audit.
-- Already applied to the connected production Supabase project.
alter table public.quotations
  add column if not exists remarks text,
  add column if not exists work_duration text;

create table if not exists public.quotation_sharing_history (
  id uuid primary key default gen_random_uuid(),
  quotation_id uuid not null references public.quotations(id) on delete cascade,
  lead_id text not null,
  lead_name text not null default '',
  quotation_no text not null default '',
  method text not null check (method in ('email', 'whatsapp')),
  recipient text not null,
  status text not null check (status in ('sent', 'failed', 'delivered', 'read', 'pending')),
  provider_message_id text,
  idempotency_key text not null unique,
  error_details text,
  sent_by uuid references public.profiles(id) on delete set null,
  sent_by_email text not null default '',
  created_at timestamptz not null default now(),
  delivered_at timestamptz
);

create index if not exists quotation_sharing_history_quotation_created_idx
  on public.quotation_sharing_history (quotation_id, created_at desc);
create index if not exists quotation_sharing_history_lead_created_idx
  on public.quotation_sharing_history (lead_id, created_at desc);

alter table public.quotation_sharing_history enable row level security;
