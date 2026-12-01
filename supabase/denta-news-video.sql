-- Add optional YouTube video support to Denta news.
-- Run once in Supabase SQL Editor. RLS policies remain unchanged.
alter table public.denta_news
  add column if not exists video_url text;

comment on column public.denta_news.video_url is
  'Optional YouTube watch, youtu.be, or embed URL displayed in the published news detail page.';
