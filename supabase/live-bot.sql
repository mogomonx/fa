-- Live PR bot (WCA Live -> Discord). Run in the Supabase SQL Editor, then append to supabase/schema.sql.
-- Idempotent: safe to run again.

-- ---------------------------------------------------------------------------
-- STEP 1: what has already been announced (read and written only by the build/bot with the service key)
-- ---------------------------------------------------------------------------
create table if not exists public.live_pings (
  feed           text        not null,
  result_id      text        not null,   -- WCA Live's id of the result
  type           text        not null check (type in ('single', 'average')),
  value          bigint      not null,   -- centiseconds / moves / WCA multi-blind encoding, lower is better
  wca_id         text,
  event_id       text,
  round_id       text,
  competition_id text,
  tag            text,                   -- PR / NR / CR / WR as tagged by WCA Live
  posted         boolean     not null default false,  -- false = saved silently (too old, or not an improvement)
  created_at     timestamptz not null default now(),
  primary key (feed, result_id, type, value)
);

alter table public.live_pings enable row level security;   -- no policies: only the service role can touch it
revoke all on public.live_pings from anon, authenticated;

create index if not exists live_pings_competition_idx on public.live_pings (feed, competition_id);
create index if not exists live_pings_created_idx on public.live_pings (feed, created_at);

-- ---------------------------------------------------------------------------
-- STEP 1b: the function that starts the workflow (same idea as trigger_build(), same Vault token)
-- ---------------------------------------------------------------------------
create or replace function public.trigger_live_poll()
returns void
language plpgsql
security definer
set search_path = public, vault, net
as $$
declare
  v_token text;
begin
  select decrypted_secret into v_token
  from vault.decrypted_secrets
  where name = 'gh_workflow_token'
  limit 1;

  if v_token is null then
    raise warning 'trigger_live_poll: Vault secret gh_workflow_token not found';
    return;
  end if;

  perform net.http_post(
    url := 'https://api.github.com/repos/mogomonx/fa/actions/workflows/live-bot.yml/dispatches',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || v_token,
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'fa-live-bot',
      'Content-Type', 'application/json'
    ),
    body := jsonb_build_object('ref', 'main', 'inputs', jsonb_build_object('dry_run', 'false'))
  );
end;
$$;

revoke all on function public.trigger_live_poll() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- STEP 2 (run this part only after the dry runs look right):
-- turn on pg_cron first (Database > Extensions > pg_cron), then:
-- ---------------------------------------------------------------------------
-- select cron.schedule('live-poll', '*/15 * * * *', $$select public.trigger_live_poll();$$);
-- select cron.schedule('live-pings-prune', '17 4 * * 0', $$delete from public.live_pings where created_at < now() - interval '60 days';$$);
--
-- Check that it fires:   select status_code, content from net._http_response order by created desc limit 5;   (204 = success)
-- Stop it:               select cron.unschedule('live-poll');
-- Run one poll by hand:  select public.trigger_live_poll();

alter table public.live_pings add column if not exists far boolean default false;
alter table public.live_pings add column if not exists message_id text;

create table if not exists public.ranking_snapshots (
  feed             text        not null,
  snapshot_date    date        not null,
  wca_id           text        not null,
  sor_single_pos   int,
  sor_single_total int,
  sor_average_pos  int,
  sor_average_total int,
  kinch_pos        int,
  kinch_score      numeric,
  created_at       timestamptz not null default now(),
  primary key (feed, snapshot_date, wca_id)
);
alter table public.ranking_snapshots enable row level security;
revoke all on public.ranking_snapshots from anon, authenticated;
