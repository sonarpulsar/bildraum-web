-- Zukunftskonferenz 2026-12-18: closing presentation ("Abschlusspräsentation"). Paste into Supabase > SQL Editor > Run (safe to run again).
-- Needs konferenz-feed.sql first (it makes the public storage bucket "feed", where the slide pictures and the PDF go).
-- The conference server (mini PC) writes one row: the operator picks and orders published Presse articles and presses
-- "Im Web veröffentlichen". The page https://bildraum-web.vercel.app/praesentation shows it full screen (+ PDF download).
-- Lock: anyone may READ; only callers that know the secret (server/feed-secret.txt on the mini PC, never on the web)
-- can write, through the two functions below. Same secret and fingerprint as konferenz-feed.sql.

create table if not exists public.konferenz_show (
  id text primary key,                          -- 'abschluss'
  ts timestamptz not null default now(),        -- set again on every new version
  title text not null default '',
  slides jsonb not null default '[]'::jsonb,    -- [{ "title": "...", "image": "<file in bucket feed>" }, ...] in show order
  pdf text not null default '',                 -- file in bucket "feed"
  deleted boolean not null default false        -- withdrawn by the operator
);

alter table public.konferenz_show enable row level security;
drop policy if exists "read" on public.konferenz_show;
create policy "read" on public.konferenz_show for select to anon, authenticated using (true);
-- no insert/update/delete policies: writes only through the functions

create or replace function public.show_put(p_secret text, p_id text, p_title text, p_slides jsonb, p_pdf text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if encode(sha256(convert_to(coalesce(p_secret, ''), 'UTF8')), 'hex') <> 'dd2964842215c0d003c162cdb70466d0db75cb713e231e86969a1bde5b368e3e' then
    raise exception 'not allowed';
  end if;
  insert into public.konferenz_show (id, ts, title, slides, pdf, deleted)
  values (p_id, now(), coalesce(p_title, ''), coalesce(p_slides, '[]'::jsonb), coalesce(p_pdf, ''), false)
  on conflict (id) do update set ts = now(), title = excluded.title, slides = excluded.slides, pdf = excluded.pdf, deleted = false;
end $$;

create or replace function public.show_delete(p_secret text, p_id text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if encode(sha256(convert_to(coalesce(p_secret, ''), 'UTF8')), 'hex') <> 'dd2964842215c0d003c162cdb70466d0db75cb713e231e86969a1bde5b368e3e' then
    raise exception 'not allowed';
  end if;
  update public.konferenz_show set deleted = true where id = p_id;
end $$;

revoke all on function public.show_put(text, text, text, jsonb, text), public.show_delete(text, text) from public;
grant execute on function public.show_put(text, text, text, jsonb, text), public.show_delete(text, text) to anon, authenticated;
