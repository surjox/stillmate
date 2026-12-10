# Supabase deployment notes

The project URL and publishable key belong in the frontend `.env.local` as
`VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Never put a service
role or secret key in a `VITE_` variable. The Edge Function uses Supabase's
server-side secret key.

## Review the remote schema first

The schema migration deliberately fails if its table, index, or function names
already exist. The follow-up migration adds a server-only finalization function
and refuses to overwrite an existing function. Neither migration alters or
reuses existing tables. Before applying them, inspect the remote project for
name collisions and review any existing objects rather than dropping or
overwriting them:

```sql
select table_schema, table_name, column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public'
  and table_name in (
    'stillmate_sessions',
    'stillmate_photos',
    'stillmate_session_creation_limits'
  )
order by table_name, ordinal_position;

select schemaname, tablename, indexname, indexdef
from pg_indexes
where schemaname = 'public'
  and (tablename like 'stillmate_%' or indexname like 'stillmate_%');

select c.relname as table_name, c.relrowsecurity as rls_enabled,
       grantee, privilege_type
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
left join information_schema.role_table_grants g
  on g.table_schema = n.nspname and g.table_name = c.relname
where n.nspname = 'public' and c.relname like 'stillmate_%';

select schemaname, tablename, policyname, roles, cmd, qual, with_check
from pg_policies
where (schemaname = 'public' and tablename like 'stillmate_%')
   or (schemaname = 'storage' and tablename = 'objects');

select id, name, public from storage.buckets where id = 'stillmate-photos';
```

Apply the migration and deploy the function manually only after reviewing those
results. The application does not add table policies or Storage policies.
Participant data and Storage operations are accessed through the Edge Function
using validated invitation tokens and its server-side key.

Apply `20261210000002_stillmate_photo_filter_editing.sql` after the two
existing Stillmate migrations and before deploying the matching Edge Function.
It adds nullable `display_filter` and `source_is_unfiltered` metadata to the
existing photo table; it does not replace the immutable upload filter used by
reservation retries and finalization. The `update-photo-filter` action only
updates the authenticated participant's submitted photo and is served through
the Edge Function, not direct client table access.
If the UI reports `Unsupported action` while saving a filter, the deployed
Edge Function is older than the frontend; applying the migration alone is not
sufficient.

New captures store unfiltered image pixels and render the selected filter in
the interface and exported strip. Older photos already contain their original
capture filter in the stored pixels, so their unfiltered source cannot be
recovered. Editing an older photo can apply a new display filter, but changing
back to the original appearance is not guaranteed to reproduce the original
pixels; the interface warns about this limitation.

The finalization function locks the session row and atomically checks expiry,
marks only the matching participant/operation/filter/hash photo as submitted,
and extends the session lifetime. Only `service_role` can call it. This database
operation is necessary because an Edge Function check followed by a separate
photo update would race with the session's expiry timestamp.

The same migration adds a server-only status-transition function. It locks the
session row, checks expiry using the database clock, and accepts only the next
state in the A-then-B progression (or a no-op for an already reached state).
It never changes expiry. Only successful photo finalization extends the
session lifetime, keeping stale requests from regressing state or extending an
expired session.

## Rate limiting, expiration, and cleanup

Session creation is limited per client IP using a database-backed atomic
counter: 10 sessions per 15 minutes and 50 per 24 hours. The Edge Function
uses the platform-provided `cf-connecting-ip` header and stores only an HMAC
of that address. Creation fails closed if that header is unavailable or the
rate-limit RPC cannot be reached.

Sessions expire 30 days after creation, extended after each confirmed photo.
Expired sessions cannot be used to upload or retrieve photos. Existing signed
image URLs last at most five minutes. Cleanup removes expired Storage objects
before deleting the session rows, waits an additional 24-hour grace period,
and handles up to 50 sessions per run; failed removals are retained for retry.
Completed sessions are therefore retained for at least 31 days after their
last confirmed photo.

For scheduled cleanup:

1. Deploy `stillmate-photos` and set `STILLMATE_CLEANUP_SECRET` as an Edge
   Function secret to a random value of at least 32 characters.
2. Enable `pg_cron`, `pg_net`, and Vault in the project.
3. Store the same cleanup secret in Vault as `stillmate_cleanup_secret`.
4. Schedule a periodic server-side request (hourly is sufficient) to
   `POST /functions/v1/stillmate-photos` with JSON
   `{"action":"cleanup-expired"}` and the
   `x-stillmate-cleanup-secret` header populated from Vault.

The cleanup action is separate from participant actions and accepts only this
dedicated secret. Do not expose it to the browser.

## Photo synchronization

The photos table is intentionally not exposed through Realtime: direct
client table access is revoked and there are no client-facing policies.
Realtime broadcast is also not used because a public broadcast channel cannot
prove participant authorization. Instead, each participant polls
`get-session` through the Edge Function with their invitation token every
15 seconds. The function refreshes signed URLs periodically and returns URLs
only for newly seen photos or when renewal is due. No Realtime publication
membership is required.

## Strip timestamps

Collaborative strips use the session's server-created `created_at` value.
Classic Booth uses the time the local session is initialized. Both are rendered
in UTC as `HH:MM · Month D, YYYY`, independent of each participant's device
timezone; downloading the strip does not change its timestamp.
