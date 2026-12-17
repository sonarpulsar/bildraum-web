-- Bildraum / Raum 3D on Supabase. Paste this whole file into Supabase > SQL Editor > Run (safe to run twice).
-- NOTE: the policies below let EVERYONE who has the site address read and change everything (test setup for colleagues).

-- ---------- tables ----------
create table if not exists public.assets (
  id text primary key,
  w int not null,
  h int not null,
  ext text not null default 'webp',
  created timestamptz not null default now()
);
create table if not exists public.items (          -- pictures and texts on both boards
  id text primary key,
  board text not null check (board in ('bild', 'raum')),
  z double precision not null default 0,           -- layer order
  data jsonb not null,                             -- asset, x, y, rot, w ... (see HANDOFF of the local version)
  locked_by text,                                  -- browser that is holding this item
  locked_at timestamptz
);
create index if not exists items_board on public.items (board);
create table if not exists public.settings (key text primary key, value text not null);
insert into public.settings (key, value) values ('bg', 'white') on conflict do nothing;
create table if not exists public.saved (          -- exported canvases (PNG files live in the storage bucket "saved")
  id text primary key,
  name text not null,
  created timestamptz not null default now()
);

-- ---------- access (open on purpose) ----------
alter table public.assets enable row level security;
alter table public.items enable row level security;
alter table public.settings enable row level security;
alter table public.saved enable row level security;
do $$
declare t text;
begin
  foreach t in array array['assets', 'items', 'settings', 'saved'] loop
    execute format('drop policy if exists "open" on public.%I', t);
    execute format('create policy "open" on public.%I for all to anon, authenticated using (true) with check (true)', t);
  end loop;
end $$;

-- ---------- functions ----------
create or replace function public.server_now() returns timestamptz language sql as $$ select now() $$;

-- One browser at a time may hold an item. Frees the other items this browser held. false = someone else has it.
create or replace function public.grab_item(p_id text, p_client text) returns boolean language plpgsql as $$
declare n int;
begin
  update public.items set locked_by = p_client, locked_at = now()
   where id = p_id and (locked_by is null or locked_by = p_client or locked_at < now() - interval '12 seconds');
  get diagnostics n = row_count;
  if n = 0 then return false; end if;
  update public.items set locked_by = null, locked_at = null where locked_by = p_client and id <> p_id;
  return true;
end $$;

create or replace function public.release_client(p_client text) returns void language sql as $$
  update public.items set locked_by = null, locked_at = null where locked_by = p_client;
$$;

create or replace function public.add_item(p_id text, p_board text, p_z double precision, p_data jsonb, p_client text) returns void language plpgsql as $$
begin
  update public.items set locked_by = null, locked_at = null where locked_by = p_client;
  insert into public.items (id, board, z, data, locked_by, locked_at) values (p_id, p_board, p_z, p_data, p_client, now());
end $$;

create or replace function public.persist_item(p_id text, p_client text, p_data jsonb) returns boolean language plpgsql as $$
declare n int;
begin
  update public.items set data = p_data, locked_at = now() where id = p_id and locked_by = p_client;
  get diagnostics n = row_count;
  return n > 0;
end $$;

grant execute on function public.server_now(), public.grab_item(text, text), public.release_client(text),
  public.add_item(text, text, double precision, jsonb, text), public.persist_item(text, text, jsonb) to anon, authenticated;

-- ---------- live updates ----------
do $$
declare t text;
begin
  foreach t in array array['assets', 'items', 'settings', 'saved'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

-- ---------- picture storage (public buckets) ----------
insert into storage.buckets (id, name, public) values ('assets', 'assets', true), ('thumbs', 'thumbs', true), ('saved', 'saved', true)
  on conflict (id) do update set public = true;
do $$
declare cmd text;
begin
  foreach cmd in array array['select', 'insert', 'update', 'delete'] loop
    execute format('drop policy if exists "bildraum open %s" on storage.objects', cmd);
  end loop;
end $$;
create policy "bildraum open select" on storage.objects for select to anon, authenticated using (bucket_id in ('assets', 'thumbs', 'saved'));
create policy "bildraum open insert" on storage.objects for insert to anon, authenticated with check (bucket_id in ('assets', 'thumbs', 'saved'));
create policy "bildraum open update" on storage.objects for update to anon, authenticated using (bucket_id in ('assets', 'thumbs', 'saved'));
create policy "bildraum open delete" on storage.objects for delete to anon, authenticated using (bucket_id in ('assets', 'thumbs', 'saved'));

-- ---------- Zukunftskonferenz (2026-12-16): caption for pictures from the stage 3 camera app ----------
alter table public.assets add column if not exists caption text not null default '';
-- 2026-12-17: "source" marks where a picture comes from ("buehne3" = stage 3 camera app); the Bühne 3 app's gallery shows only those.
alter table public.assets add column if not exists source text not null default '';
