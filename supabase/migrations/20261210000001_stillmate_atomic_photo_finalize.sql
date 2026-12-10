do $$
begin
  if to_regclass('public.stillmate_sessions') is null
    or to_regclass('public.stillmate_photos') is null
    or to_regclass('public.stillmate_session_creation_limits') is null
  then
    raise exception 'Apply the Stillmate private-photo schema migration before this migration';
  end if;

  if to_regprocedure('public.finalize_stillmate_photo(uuid,uuid,uuid,text,text)') is not null
    or to_regprocedure('public.finalize_stillmate_photo(uuid,uuid,uuid,text,text,text)') is not null
  then
    raise exception 'finalize_stillmate_photo already exists; inspect and remove obsolete overloads before applying this migration';
  end if;
  if to_regprocedure('public.transition_stillmate_session(uuid,text,text)') is not null then
    raise exception 'transition_stillmate_session already exists; inspect it before applying this migration';
  end if;
  if to_regclass('public.stillmate_sessions_expires_at_idx') is not null
    or to_regclass('public.stillmate_session_creation_limits_daily_idx') is not null
  then
    raise exception 'Stillmate cleanup indexes already exist; inspect them before applying this migration';
  end if;

  if not exists (
    select 1
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'stillmate_sessions'
        and column_name = 'expires_at'
  ) or not exists (
    select 1
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'stillmate_photos'
        and column_name in ('status', 'session_id', 'participant', 'operation_id', 'content_hash', 'filter')
      group by table_name
      having count(distinct column_name) = 6
  ) or not exists (
    select 1
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'stillmate_session_creation_limits'
        and column_name = 'daily_window_started_at'
  ) then
    raise exception 'Stillmate tables are missing columns required for atomic photo finalization';
  end if;
end
$$;

create index stillmate_sessions_expires_at_idx
  on public.stillmate_sessions (expires_at);

create index stillmate_session_creation_limits_daily_idx
  on public.stillmate_session_creation_limits (daily_window_started_at);

create function public.transition_stillmate_session(
  p_session_id uuid,
  p_expected_status text,
  p_target_status text
)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_current_status text;
  v_expires_at timestamptz;
  v_now timestamptz;
begin
  if p_expected_status is null
    or p_target_status is null
  then
    return 'invalid';
  end if;

  select status, expires_at
    into v_current_status, v_expires_at
    from public.stillmate_sessions
    where id = p_session_id
    for update;

  if not found or v_expires_at <= clock_timestamp() then
    return 'expired';
  end if;

  if p_expected_status not in (
    'created',
    'participant_a_capturing',
    'waiting_for_participant_b',
    'participant_b_capturing',
    'completed'
  ) or p_target_status not in (
    'created',
    'participant_a_capturing',
    'waiting_for_participant_b',
    'participant_b_capturing',
    'completed'
  ) then
    return 'invalid';
  end if;

  if v_current_status <> p_expected_status then
    return 'stale';
  end if;

  v_now := clock_timestamp();
  if p_target_status = v_current_status then
    return v_current_status;
  end if;

  if not (
    (v_current_status = 'created' and p_target_status = 'participant_a_capturing')
    or (v_current_status = 'participant_a_capturing' and p_target_status = 'waiting_for_participant_b')
    or (v_current_status = 'waiting_for_participant_b' and p_target_status = 'participant_b_capturing')
    or (v_current_status = 'participant_b_capturing' and p_target_status = 'completed')
  ) then
    return 'invalid';
  end if;

  update public.stillmate_sessions
    set status = p_target_status, updated_at = v_now
    where id = p_session_id and expires_at > clock_timestamp();
  if not found then
    return 'expired';
  end if;

  return p_target_status;
end
$$;

create function public.finalize_stillmate_photo(
  p_session_id uuid,
  p_photo_id uuid,
  p_operation_id uuid,
  p_participant text,
  p_filter text,
  p_content_hash text
)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_expires_at timestamptz;
  v_now timestamptz;
begin
  if p_participant is null or p_participant not in ('A', 'B')
    or p_filter is null or p_filter not in ('natural', 'warm', 'faded', 'mono')
  then
    return 'not_uploading';
  end if;

  select expires_at
    into v_expires_at
    from public.stillmate_sessions
    where id = p_session_id
    for update;

  if not found or v_expires_at <= clock_timestamp() then
    return 'expired';
  end if;

  update public.stillmate_photos
    set status = 'submitted', submitted_at = clock_timestamp()
    where id = p_photo_id
      and session_id = p_session_id
      and participant = p_participant
      and operation_id = p_operation_id
      and filter = p_filter
      and content_hash = p_content_hash
      and status = 'uploading'
      and exists (
        select 1
          from public.stillmate_sessions
          where id = p_session_id and expires_at > clock_timestamp()
      );

  if found then
    v_now := clock_timestamp();
    update public.stillmate_sessions
      set updated_at = v_now, expires_at = v_now + interval '30 days'
      where id = p_session_id;
    return 'finalized';
  end if;

  if exists (
    select 1
      from public.stillmate_photos
      where id = p_photo_id
        and session_id = p_session_id
        and participant = p_participant
        and operation_id = p_operation_id
        and filter = p_filter
        and content_hash = p_content_hash
        and status = 'submitted'
  ) then
    return 'already_submitted';
  end if;

  return 'not_uploading';
end
$$;

revoke all on function public.finalize_stillmate_photo(uuid, uuid, uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.finalize_stillmate_photo(uuid, uuid, uuid, text, text, text)
  to service_role;
revoke all on function public.transition_stillmate_session(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.transition_stillmate_session(uuid, text, text)
  to service_role;
