-- Ejecutar una vez después de schema.sql y public-booking.sql desde el SQL Editor.
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS activo boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION public.is_tenant_active(p_tenant_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.tenants AS tenant
    WHERE tenant.id = p_tenant_id
      AND tenant.activo
      AND public.is_tenant_member(tenant.id)
  );
$$;

REVOKE ALL ON FUNCTION public.is_tenant_active(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_tenant_active(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.require_active_tenant_for_appointment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  tenant_is_active boolean;
BEGIN
  SELECT tenant.activo
  INTO tenant_is_active
  FROM public.tenants AS tenant
  WHERE tenant.id = NEW.tenant_id;

  IF NOT COALESCE(tenant_is_active, false) THEN
    RAISE EXCEPTION 'business is not available'
      USING ERRCODE = 'P0002';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS appointments_require_active_tenant
  ON public.appointments;
CREATE TRIGGER appointments_require_active_tenant
  BEFORE INSERT ON public.appointments
  FOR EACH ROW
  EXECUTE FUNCTION public.require_active_tenant_for_appointment();

REVOKE ALL ON FUNCTION public.require_active_tenant_for_appointment()
  FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS appointments_insert_member ON public.appointments;
CREATE POLICY appointments_insert_member ON public.appointments
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_tenant_member(tenant_id)
    AND public.is_tenant_active(tenant_id)
  );

DROP POLICY IF EXISTS appointments_update_member ON public.appointments;
CREATE POLICY appointments_update_member ON public.appointments
  FOR UPDATE TO authenticated
  USING (
    public.is_tenant_member(tenant_id)
    AND public.is_tenant_active(tenant_id)
  )
  WITH CHECK (
    public.is_tenant_member(tenant_id)
    AND public.is_tenant_active(tenant_id)
  );

DROP POLICY IF EXISTS appointments_delete_manager ON public.appointments;
CREATE POLICY appointments_delete_manager ON public.appointments
  FOR DELETE TO authenticated
  USING (
    public.is_tenant_member(tenant_id, ARRAY['owner', 'admin'])
    AND public.is_tenant_active(tenant_id)
  );

DROP POLICY IF EXISTS blocked_times_insert_manager ON public.blocked_times;
CREATE POLICY blocked_times_insert_manager ON public.blocked_times
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_tenant_member(tenant_id, ARRAY['owner', 'admin'])
    AND public.is_tenant_active(tenant_id)
  );

DROP POLICY IF EXISTS blocked_times_update_manager ON public.blocked_times;
CREATE POLICY blocked_times_update_manager ON public.blocked_times
  FOR UPDATE TO authenticated
  USING (
    public.is_tenant_member(tenant_id, ARRAY['owner', 'admin'])
    AND public.is_tenant_active(tenant_id)
  )
  WITH CHECK (
    public.is_tenant_member(tenant_id, ARRAY['owner', 'admin'])
    AND public.is_tenant_active(tenant_id)
  );

DROP POLICY IF EXISTS blocked_times_delete_manager ON public.blocked_times;
CREATE POLICY blocked_times_delete_manager ON public.blocked_times
  FOR DELETE TO authenticated
  USING (
    public.is_tenant_member(tenant_id, ARRAY['owner', 'admin'])
    AND public.is_tenant_active(tenant_id)
  );

