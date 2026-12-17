-- Zukunftskonferenz addition. Paste into Supabase > SQL Editor > Run (safe to run again). Also part of schema.sql.
-- ---------- Zukunftskonferenz (2026-12-16): caption for pictures from the stage 3 camera app ----------
alter table public.assets add column if not exists caption text not null default '';
-- 2026-12-17: "source" marks where a picture comes from ("buehne3" = stage 3 camera app); the Bühne 3 app's gallery shows only those.
alter table public.assets add column if not exists source text not null default '';
