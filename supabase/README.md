# Supabase

The project uses the public `anon` key in browser and server-side clients.
`SUPABASE_SERVICE_ROLE_KEY` is used only by server-side Mercado Pago routes and
must never be exposed to the browser or committed to the repository.

The database already has `schema.sql`. Apply `public-booking.sql` once in the
Supabase SQL Editor after that schema. It adds the secured RPCs required to
create a first owner workspace and public booking; neither operation can be
done safely with the current table policies alone.

After `public-booking.sql`, run `security-updates.sql` once in the Supabase SQL
Editor to add tenant pause controls and restrict booking/availability to active
businesses.

Run `professional-slot-duration.sql` after `security-updates.sql` and before
`fix-public-booking-rpc.sql`. It adds the professional slot interval and
per-weekday working hours. Existing professionals are initialized with
09:00–13:00 and 14:00–18:00 for every day; new professionals receive the same
defaults. This migration does not update existing appointments.

Then run `fix-public-booking-rpc.sql` to replace the public booking views with
restricted `SECURITY DEFINER` RPCs; the application uses these RPCs for public
booking data and availability.

Run `realtime-availability.sql` in the Supabase SQL Editor to broadcast
availability invalidations after appointment or blocked-time changes. The
broadcast contains no appointment or customer data. Public booking pages use it
to refresh immediately and retain a 15-second polling fallback.

After `realtime-availability.sql`, run
[`professional-working-hours-admin.sql`](./professional-working-hours-admin.sql).
It grants tenant-scoped working-hours access to owners/admins and adds an atomic
save RPC that broadcasts schedule changes. The script does not read or modify
appointments.

Run `tenant-photos.sql` after the other schema and security scripts to create the
public tenant photo bucket, its row-level policies, the five-photo limit, and
the public gallery RPC.

To migrate appointment states, back up the database and run
[`appointment-statuses.sql`](./appointment-statuses.sql) after the other SQL
scripts and before deploying the matching application version. It normalizes
legacy appointment statuses to `pending`, `confirmed`,
`completed`, or `cancelled`, updates the booking/availability RPCs, and enforces
valid transitions. Legacy `conflicto_revision` rows become cancelled; review
their related payments and issue refunds when appropriate before running it.
Expired and cancelled appointments no longer block availability.

For invitation-only access, keep email/password sign-in enabled and disable
public sign-ups in the Supabase Auth settings. Create users through the
Supabase invitation flow; the app intentionally has no public sign-up form.

The weekly working-hours table is seeded with defaults; the admin panel allows
owners/admins to customize multiple ranges per weekday after running the
working-hours admin script above.

Run `mercado-pago.sql` after the schema, booking RPC, working-hours, tenant-photo,
and appointment-status scripts. It adds per-service deposit settings, private
OAuth credential/state tables, order and idempotency fields, durable webhook
event records, and the server-only RPC that applies verified order results.
OAuth credentials are encrypted by the application and the new tables deny
access to `anon` and `authenticated`; only the server's service-role client can
read or write them.

Configure the Mercado Pago application with the exact `MP_REDIRECT_URI` and
enable the `orders` webhook event at
`APP_URL/api/webhooks/mercadopago`. The server needs
`SUPABASE_SERVICE_ROLE_KEY`, `APP_URL`, `MP_TOKEN_ENCRYPTION_KEY` (32 random
bytes encoded as Base64), `MP_OAUTH_STATE_SECRET` (at least 32 random bytes),
and `MP_WEBHOOK_SECRET` in
addition to `MP_CLIENT_ID`, `MP_CLIENT_SECRET`, and `MP_REDIRECT_URI`.
`MP_ACCESS_TOKEN` is only a local test fallback when
`MP_ALLOW_PLATFORM_TEST_FALLBACK=true`, `NODE_ENV` is not production, and the
token was copied from the **Test** environment in Mercado Pago Developers (test
tokens may start with `TEST-` or `APP_USR-`); do not enable that fallback in
Netlify production.
