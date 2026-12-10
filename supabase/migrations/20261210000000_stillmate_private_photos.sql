-- Refuse to reuse pre-existing objects: review remote schema before deploying.
do $$
begin
  if to_regclass('public.stillmate_sessions') is not null
    or to_regclass('public.stillmate_photos') is not null
    or to_regclass('public.stillmate_session_creation_limits') is not null
    or to_regclass('public.stillmate_photos_session_status_idx') is not null
    or to_regprocedure('public.consume_stillmate_session_creation_limit(text,timestamp with time zone)') is not null
  then
    raise exception 'Stillmate storage objects already exist; inspect their schema, constraints, grants, and policies before applying this migration';
  end if;

  if not exists (
    select 1 from storage.buckets where id = 'stillmate-photos' and public = false
  ) then
    raise exception 'Expected private Storage bucket stillmate-photos';
  end if;
end
$$;

-- Photo access is mediated by the stillmate-photos Edge Function. These
-- tables intentionally have no client-facing RLS policies or table grants.
create table public.stillmate_sessions (
  id uuid primary key,
  frame_count smallint not null check (frame_count between 2 and 6),
  status text not null default 'created'
    check (status in (
      'created',
      'participant_a_capturing',
      'waiting_for_participant_b',
      'participant_b_capturing',
      'completed'
    )),
  participant_a_token_hash text not null,
  participant_b_token_hash text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '30 days')
);

create table public.stillmate_photos (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.stillmate_sessions(id) on delete cascade,
  participant text not null check (participant in ('A', 'B')),
  frame_number smallint not null check (frame_number between 1 and 6),
  storage_path text not null unique,
  operation_id uuid not null,
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  filter text not null default 'natural'
    check (filter in ('natural', 'warm', 'faded', 'mono')),
  mime_type text not null default 'image/jpeg'
    check (mime_type = 'image/jpeg'),
  byte_size integer not null check (byte_size > 0),
  status text not null default 'uploading'
    check (status in ('uploading', 'submitted')),
  upload_lease_until timestamptz not null,
  created_at timestamptz not null default now(),
  submitted_at timestamptz,
  unique (session_id, participant, frame_number),
  unique (session_id, participant, operation_id)
);

create index stillmate_photos_session_status_idx
  on public.stillmate_photos (session_id, status, frame_number);

-- Persistent, atomic per-IP limits avoid per-instance Edge Function memory.
create table public.stillmate_session_creation_limits (
  ip_hash text primary key check (ip_hash ~ '^[0-9a-f]{64}$'),
  short_window_started_at timestamptz not null,
  short_window_count bigint not null,
  daily_window_started_at timestamptz not null,
  daily_count bigint not null,
  updated_at timestamptz not null
);

create function public.consume_stillmate_session_creation_limit(
  p_ip_hash text,
  p_now timestamptz
)
returns table (allowed boolean, retry_after_seconds integer)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_short_started timestamptz;
  v_short_count bigint;
  v_daily_started timestamptz;
  v_daily_count bigint;
begin
  insert into public.stillmate_session_creation_limits as limits (
    ip_hash,
    short_window_started_at,
    short_window_count,
    daily_window_started_at,
    daily_count,
    updated_at
  )
  values (p_ip_hash, p_now, 1, p_now, 1, p_now)
  on conflict (ip_hash) do update set
    short_window_started_at = case
      when limits.short_window_started_at <= p_now - interval '15 minutes'
        then p_now
      else limits.short_window_started_at
    end,
    short_window_count = case
      when limits.short_window_started_at <= p_now - interval '15 minutes'
        then 1
      else least(limits.short_window_count + 1, 1000000)
    end,
    daily_window_started_at = case
      when limits.daily_window_started_at <= p_now - interval '24 hours'
        then p_now
      else limits.daily_window_started_at
    end,
    daily_count = case
      when limits.daily_window_started_at <= p_now - interval '24 hours'
        then 1
      else least(limits.daily_count + 1, 1000000)
    end,
    updated_at = p_now
  returning
    limits.short_window_started_at,
    limits.short_window_count,
    limits.daily_window_started_at,
    limits.daily_count
  into v_short_started, v_short_count, v_daily_started, v_daily_count;

  return query
  select
    v_short_count <= 10 and v_daily_count <= 50,
    greatest(
      case when v_short_count > 10
        then ceil(extract(epoch from (v_short_started + interval '15 minutes' - p_now)))::integer
        else 0
      end,
      case when v_daily_count > 50
        then ceil(extract(epoch from (v_daily_started + interval '24 hours' - p_now)))::integer
        else 0
      end
    );
end
$$;

alter table public.stillmate_sessions enable row level security;
alter table public.stillmate_photos enable row level security;
alter table public.stillmate_session_creation_limits enable row level security;

revoke all on public.stillmate_sessions from public, anon, authenticated;
revoke all on public.stillmate_photos from public, anon, authenticated;
revoke all on public.stillmate_session_creation_limits from public, anon, authenticated;
grant all on public.stillmate_sessions to service_role;
grant all on public.stillmate_photos to service_role;
grant all on public.stillmate_session_creation_limits to service_role;
revoke all on function public.consume_stillmate_session_creation_limit(text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.consume_stillmate_session_creation_limit(text, timestamptz)
  to service_role;
