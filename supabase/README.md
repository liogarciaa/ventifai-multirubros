# Supabase

The project uses the public `anon` key in browser and server-side clients. Do not
put a service-role key in `.env.local` or expose one to the browser.

The database already has `schema.sql`. Apply `public-booking.sql` once in the
Supabase SQL Editor after that schema. It adds the secured RPCs required to
create a first owner workspace and public booking; neither operation can be
done safely with the current table policies alone.

After `public-booking.sql`, run `security-updates.sql` once in the Supabase SQL
Editor to add tenant pause controls and restrict booking/availability to active
businesses. Then run `fix-public-booking-rpc.sql` to replace the public booking
views with restricted `SECURITY DEFINER` RPCs; the application uses these RPCs
for public booking data and availability.

Run `realtime-availability.sql` in the Supabase SQL Editor to broadcast
availability invalidations after appointment or blocked-time changes. The
broadcast contains no appointment or customer data. Public booking pages use it
to refresh immediately and retain a 15-second polling fallback.

Run `tenant-photos.sql` after the other schema and security scripts to create the
public tenant photo bucket, its row-level policies, the five-photo limit, and
the public gallery RPC.

For invitation-only access, keep email/password sign-in enabled and disable
public sign-ups in the Supabase Auth settings. Create users through the
Supabase invitation flow; the app intentionally has no public sign-up form.

Availability currently uses the schedule already embedded in the app:
09:00–18:00, with starts at 09:00, 10:00, 11:00, 12:00, and 14:00–17:00.
The database schema does not yet contain configurable weekly opening hours.
