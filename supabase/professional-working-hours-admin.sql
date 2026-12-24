BEGIN;

REVOKE ALL ON TABLE public.professional_working_hours
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.professional_working_hours
  TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'professional_working_hours'
      AND policyname = 'professional_working_hours_select_manager'
  ) THEN
    EXECUTE $policy$
      CREATE POLICY professional_working_hours_select_manager
      ON public.professional_working_hours
      FOR SELECT
      TO authenticated
      USING (
        public.is_tenant_member(
          tenant_id,
          ARRAY['owner', 'admin']::text[]
        )
      )
    $policy$;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'professional_working_hours'
      AND policyname = 'professional_working_hours_insert_manager'
  ) THEN
    EXECUTE $policy$
      CREATE POLICY professional_working_hours_insert_manager
      ON public.professional_working_hours
      FOR INSERT
      TO authenticated
      WITH CHECK (
        public.is_tenant_member(
          tenant_id,
          ARRAY['owner', 'admin']::text[]
        )
      )
    $policy$;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'professional_working_hours'
      AND policyname = 'professional_working_hours_update_manager'
  ) THEN
    EXECUTE $policy$
      CREATE POLICY professional_working_hours_update_manager
      ON public.professional_working_hours
      FOR UPDATE
      TO authenticated
      USING (
        public.is_tenant_member(
          tenant_id,
          ARRAY['owner', 'admin']::text[]
        )
      )
      WITH CHECK (
        public.is_tenant_member(
          tenant_id,
          ARRAY['owner', 'admin']::text[]
        )
      )
    $policy$;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'professional_working_hours'
      AND policyname = 'professional_working_hours_delete_manager'
  ) THEN
    EXECUTE $policy$
      CREATE POLICY professional_working_hours_delete_manager
      ON public.professional_working_hours
      FOR DELETE
      TO authenticated
      USING (
        public.is_tenant_member(
          tenant_id,
          ARRAY['owner', 'admin']::text[]
        )
      )
    $policy$;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_professional_working_hours(
  p_tenant_id uuid,
  p_professional_id uuid,
  p_hours jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  tenant_slug text;
BEGIN
  IF auth.uid() IS NULL
    OR NOT public.is_tenant_member(
      p_tenant_id,
      ARRAY['owner', 'admin']::text[]
    ) THEN
    RAISE EXCEPTION 'not authorized to edit these working hours'
      USING ERRCODE = '42501';
  END IF;

  IF p_hours IS NULL OR jsonb_typeof(p_hours) <> 'array' THEN
    RAISE EXCEPTION 'working hours must be a JSON array'
      USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.professionals AS professional
    WHERE professional.tenant_id = p_tenant_id
      AND professional.id = p_professional_id
  ) THEN
    RAISE EXCEPTION 'professional is not part of this business'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_hours) AS item(value)
    WHERE jsonb_typeof(item.value) <> 'object'
      OR COALESCE(item.value ->> 'weekday', '') !~ '^[0-6]$'
      OR COALESCE(item.value ->> 'start_time', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      OR COALESCE(item.value ->> 'end_time', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
  ) THEN
    RAISE EXCEPTION 'working hours contain an invalid day or time'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_hours) AS item(value)
    WHERE (item.value ->> 'end_time')::time
      <= (item.value ->> 'start_time')::time
  ) THEN
    RAISE EXCEPTION 'working-hour end must be after its start'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_hours) WITH ORDINALITY AS first_item(value, position)
    JOIN jsonb_array_elements(p_hours) WITH ORDINALITY AS second_item(value, position)
      ON first_item.position < second_item.position
      AND first_item.value ->> 'weekday' = second_item.value ->> 'weekday'
      AND (first_item.value ->> 'start_time')::time
        < (second_item.value ->> 'end_time')::time
      AND (second_item.value ->> 'start_time')::time
        < (first_item.value ->> 'end_time')::time
  ) THEN
    RAISE EXCEPTION 'working-hour ranges cannot overlap'
      USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.professional_working_hours
  WHERE tenant_id = p_tenant_id
    AND professional_id = p_professional_id;

  INSERT INTO public.professional_working_hours (
    tenant_id,
    professional_id,
    weekday,
    start_time,
    end_time
  )
  SELECT
    p_tenant_id,
    p_professional_id,
    (item.value ->> 'weekday')::smallint,
    (item.value ->> 'start_time')::time,
    (item.value ->> 'end_time')::time
  FROM jsonb_array_elements(p_hours) AS item(value);

  SELECT tenant.slug
  INTO tenant_slug
  FROM public.tenants AS tenant
  WHERE tenant.id = p_tenant_id;

  IF tenant_slug IS NOT NULL THEN
    PERFORM realtime.send(
      payload => '{}'::jsonb,
      event => 'availability_changed',
      topic => 'booking-availability:' || tenant_slug,
      private => false
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.save_professional_working_hours(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_professional_working_hours(uuid, uuid, jsonb)
  TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
