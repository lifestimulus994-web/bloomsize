-- Bloomsize: paid orders + private PDF bucket for automatic delivery.
-- Run once in Supabase → SQL Editor.

create table if not exists public.orders (
  order_id    text primary key,          -- Flitt order_id (bz-...)
  payment_id  text,
  email       text not null,
  plan_id     text not null,             -- food | pro
  program_id  text,                      -- boost | balance | lazy (food only)
  amount      integer,                   -- tetri
  currency    text,
  is_test     boolean default false,
  created_at  timestamptz not null default now(),
  emailed_at  timestamptz                -- set once the email went out
);

-- RLS on with no policies: only the server (service role key) can read/write.
alter table public.orders enable row level security;

-- Private bucket for the three program PDFs: boost.pdf, balance.pdf, lazy.pdf
insert into storage.buckets (id, name, public)
values ('program-pdfs', 'program-pdfs', false)
on conflict (id) do nothing;
