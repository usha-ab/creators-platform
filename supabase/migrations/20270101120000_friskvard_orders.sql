-- Friskvårdsordrar: en rad per ordermejl från Benifex (Benify) och Epassi.
--
-- Raden är låset som gör omkörning ofarlig (dedupe_key är unik) och listan
-- över det som stannat hos en människa (status 'review'). Själva kortet är
-- som förut en rad i bookings; den slutliga spärren mot två kort för ett köp
-- är bookings_external_order_ref_uidx.
--
-- Namn och e-post ligger här bara tills ordern är hanterad. När kortet är
-- utfärdat eller raden avfärdad nollas de; uppgifterna finns då i bokningen.
-- Avfärdade rader och provkörningar gallras efter 90 dagar (cron data-retention).
--
-- Bara servern (service role) läser och skriver: RLS utan policyer.
-- Additiv. Rör inga befintliga rader.

create table if not exists public.friskvard_orders (
  id uuid primary key default gen_random_uuid(),
  -- 'benify:<ordernummer>' / 'epassi:<kod>', eller 'mail:<hash>' när mejlet inte gav någon order.
  dedupe_key text not null unique,
  provider text not null check (provider in ('benify', 'epassi')),
  order_ref text,
  status text not null check (status in ('processing', 'issued', 'review', 'dry_run', 'dismissed')),
  reason text,
  warnings text[] not null default '{}',
  sessions integer check (sessions is null or sessions > 0),
  amount_ore integer check (amount_ore is null or amount_ore > 0),
  purchased_at timestamptz,
  buyer_name text,
  buyer_email text,
  mail_subject text,
  booking_id uuid references public.bookings(id) on delete set null,
  mail_sent_at timestamptz,
  attempt integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.friskvard_orders is
  'Ordermejl från Benifex och Epassi: lås mot dubbletter och lista över det som behöver en människa. Se docs/friskvard-automatik.md.';

create index if not exists friskvard_orders_provider_status_idx
  on public.friskvard_orders (provider, status, created_at desc);

alter table public.friskvard_orders enable row level security;
revoke all on public.friskvard_orders from anon, authenticated;

comment on column public.bookings.external_order_ref is
  'Köpets nummer i en extern förmånsportal: ordernumret i Benify, verifieringskoden i Epassi. Används för kreditering vid ånger och hindrar två kort för samma köp.';
