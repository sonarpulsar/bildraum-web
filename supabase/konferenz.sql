-- Zukunftskonferenz addition. Paste into Supabase > SQL Editor > Run (safe to run again). Also part of schema.sql.
-- ---------- Zukunftskonferenz (2026-12-16): caption for pictures from the stage 3 camera app ----------
alter table public.assets add column if not exists caption text not null default '';
