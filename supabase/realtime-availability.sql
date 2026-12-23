BEGIN;

CREATE OR REPLACE FUNCTION public.broadcast_booking_availability_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  target_tenant_id uuid;
  target_slug text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    target_tenant_id := OLD.tenant_id;
  ELSE
    target_tenant_id := NEW.tenant_id;
  END IF;

  SELECT tenant.slug
  INTO target_slug
  FROM public.tenants AS tenant
  WHERE tenant.id = target_tenant_id;

  IF target_slug IS NOT NULL THEN
    PERFORM realtime.send(
      payload => '{}'::jsonb,
      event => 'availability_changed',
      topic => 'booking-availability:' || target_slug,
      private => false
    );
  END IF;

  RETURN NULL;
EXCEPTION
  WHEN OTHERS THEN
    RAISE WARNING 'Could not broadcast booking availability for tenant %: %',
      target_tenant_id, SQLERRM;
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.broadcast_booking_availability_change()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS appointments_broadcast_availability
  ON public.appointments;
CREATE TRIGGER appointments_broadcast_availability
  AFTER INSERT OR UPDATE OR DELETE ON public.appointments
  FOR EACH ROW
  EXECUTE FUNCTION public.broadcast_booking_availability_change();

DROP TRIGGER IF EXISTS blocked_times_broadcast_availability
  ON public.blocked_times;
CREATE TRIGGER blocked_times_broadcast_availability
  AFTER INSERT OR UPDATE OR DELETE ON public.blocked_times
  FOR EACH ROW
  EXECUTE FUNCTION public.broadcast_booking_availability_change();

COMMIT;
