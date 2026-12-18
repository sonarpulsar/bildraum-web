-- Zukunftskonferenz 2026-12-18: stage 3 news feed. Paste into Supabase > SQL Editor > Run (safe to run again).
-- The conference server (mini PC) writes News (published Presse articles) and Nachrichten "an Bühne 3";
-- the Bühne 3 App on the stage 3 laptop reads them (anon key) and shows a "Später / Ansehen" popup.
-- Lock: anyone may READ, but only callers that know the secret (server/feed-secret.txt on the mini PC, never on the web)
-- can write, through the two functions below. Only the secret's SHA-256 fingerprint is stored here.

create table if not exists public.konferenz_feed (
  id text primary key,                         -- article id or message id from the conference server
  kind text not null check (kind in ('news', 'nachricht')),
  ts timestamptz not null default now(),       -- set again when an article is published again
  title text not null default '',              -- news: article title
  text text not null default '',               -- nachricht: message text
  image text not null default '',              -- news: file name in storage bucket "feed" (PNG, full article)
  thumb text not null default '',              -- news: small JPG in bucket "feed"
  deleted boolean not null default false       -- article taken back / message deleted
);
create index if not exists konferenz_feed_ts on public.konferenz_feed (ts);

alter table public.konferenz_feed enable row level security;
drop policy if exists "read" on public.konferenz_feed;
create policy "read" on public.konferenz_feed for select to anon, authenticated using (true);
-- no insert/update/delete policies: writes only through the functions

create or replace function public.feed_put(p_secret text, p_id text, p_kind text, p_title text, p_text text, p_image text, p_thumb text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if encode(sha256(convert_to(coalesce(p_secret, ''), 'UTF8')), 'hex') <> 'dd2964842215c0d003c162cdb70466d0db75cb713e231e86969a1bde5b368e3e' then
    raise exception 'not allowed';
  end if;
  insert into public.konferenz_feed (id, kind, ts, title, text, image, thumb, deleted)
  values (p_id, p_kind, now(), coalesce(p_title, ''), coalesce(p_text, ''), coalesce(p_image, ''), coalesce(p_thumb, ''), false)
  on conflict (id) do update set kind = excluded.kind, ts = now(), title = excluded.title, text = excluded.text,
    image = excluded.image, thumb = excluded.thumb, deleted = false;
end $$;

create or replace function public.feed_delete(p_secret text, p_id text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if encode(sha256(convert_to(coalesce(p_secret, ''), 'UTF8')), 'hex') <> 'dd2964842215c0d003c162cdb70466d0db75cb713e231e86969a1bde5b368e3e' then
    raise exception 'not allowed';
  end if;
  update public.konferenz_feed set deleted = true where id = p_id;
end $$;

revoke all on function public.feed_put(text, text, text, text, text, text, text), public.feed_delete(text, text) from public;
grant execute on function public.feed_put(text, text, text, text, text, text, text), public.feed_delete(text, text) to anon, authenticated;

-- live updates (optional for the laptop; it can also just poll)
do $$ begin
  alter publication supabase_realtime add table public.konferenz_feed;
exception when duplicate_object then null;
end $$;

-- pictures: public bucket "feed"; anyone may read and add files, nobody may change or delete them (new name per version)
insert into storage.buckets (id, name, public) values ('feed', 'feed', true) on conflict (id) do update set public = true;
drop policy if exists "feed select" on storage.objects;
drop policy if exists "feed insert" on storage.objects;
create policy "feed select" on storage.objects for select to anon, authenticated using (bucket_id = 'feed');
create policy "feed insert" on storage.objects for insert to anon, authenticated with check (bucket_id = 'feed');
