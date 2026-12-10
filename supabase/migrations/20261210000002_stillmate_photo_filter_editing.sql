do $$
begin
  if to_regclass('public.stillmate_photos') is null then
    raise exception 'Apply the Stillmate private-photo schema migration before this migration';
  end if;

  if exists (
    select 1
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'stillmate_photos'
        and column_name in ('display_filter', 'source_is_unfiltered')
    ) then
    raise exception 'Stillmate filter-editing columns already exist; inspect them before applying this migration';
  end if;
end
$$;

alter table public.stillmate_photos
  add column display_filter text
    check (display_filter is null or display_filter in ('natural', 'warm', 'faded', 'mono')),
  add column source_is_unfiltered boolean not null default false;
