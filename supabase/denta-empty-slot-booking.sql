-- Denta: empty-slot recovery and first-claim booking
-- Additive migration. Existing clinic, patient and appointment records are preserved.
-- RLS remains enabled. Public users can see only future open slots and claim through an atomic RPC.

BEGIN;

CREATE TABLE IF NOT EXISTS public.denta_open_slots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  clinic_name text NOT NULL,
  location_text text,
  dentist_id uuid,
  slot_at timestamptz NOT NULL,
  duration_minutes integer NOT NULL DEFAULT 30 CHECK (duration_minutes BETWEEN 10 AND 240),
  treatment text,
  platform_fee_toman bigint NOT NULL DEFAULT 0 CHECK (platform_fee_toman >= 0),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','claimed','cancelled','expired')),
  claimed_patient_id uuid REFERENCES public.patients(id),
  appointment_id uuid REFERENCES public.appointments(id),
  claimed_at timestamptz,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS denta_open_slots_public_idx
  ON public.denta_open_slots (slot_at) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS denta_open_slots_clinic_idx
  ON public.denta_open_slots (clinic_id, slot_at DESC);

ALTER TABLE public.denta_open_slots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.denta_open_slots FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.denta_open_slots TO anon, authenticated;

DROP POLICY IF EXISTS "Public can view future open Denta slots" ON public.denta_open_slots;
CREATE POLICY "Public can view future open Denta slots"
ON public.denta_open_slots FOR SELECT TO anon, authenticated
USING (status = 'open' AND slot_at > now());

DROP POLICY IF EXISTS "Clinic members can view their Denta slots" ON public.denta_open_slots;
CREATE POLICY "Clinic members can view their Denta slots"
ON public.denta_open_slots FOR SELECT TO authenticated
USING (
  public.is_denta_super_admin()
  OR public.current_clinic_role(clinic_id) IN ('manager','secretary')
);

CREATE OR REPLACE FUNCTION public.denta_create_open_slot(
  p_clinic_id uuid,
  p_slot_at timestamptz,
  p_duration_minutes integer DEFAULT 30,
  p_treatment text DEFAULT NULL,
  p_location_text text DEFAULT NULL,
  p_platform_fee_toman bigint DEFAULT 0,
  p_dentist_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
  v_clinic_name text;
BEGIN
  IF auth.uid() IS NULL OR NOT (
    public.is_denta_super_admin()
    OR public.current_clinic_role(p_clinic_id) IN ('manager','secretary')
  ) THEN
    RAISE EXCEPTION 'اجازه ثبت ساعت خالی برای این کلینیک را ندارید';
  END IF;
  IF p_slot_at <= now() THEN RAISE EXCEPTION 'زمان نوبت باید در آینده باشد'; END IF;
  IF p_duration_minutes < 10 OR p_duration_minutes > 240 THEN RAISE EXCEPTION 'مدت نوبت معتبر نیست'; END IF;
  IF p_platform_fee_toman < 0 THEN RAISE EXCEPTION 'مبلغ نمی‌تواند منفی باشد'; END IF;

  SELECT c.name INTO v_clinic_name FROM public.clinics c WHERE c.id = p_clinic_id;
  IF v_clinic_name IS NULL THEN RAISE EXCEPTION 'کلینیک پیدا نشد'; END IF;

  INSERT INTO public.denta_open_slots
    (clinic_id, clinic_name, location_text, dentist_id, slot_at, duration_minutes, treatment, platform_fee_toman, created_by)
  VALUES
    (p_clinic_id, v_clinic_name, NULLIF(trim(p_location_text), ''), p_dentist_id, p_slot_at,
     p_duration_minutes, NULLIF(trim(p_treatment), ''), p_platform_fee_toman, auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.denta_claim_open_slot(
  p_slot_id uuid,
  p_full_name text,
  p_phone text
)
RETURNS TABLE (appointment_id uuid, clinic_name text, slot_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_slot public.denta_open_slots%ROWTYPE;
  v_patient_id uuid;
  v_appointment_id uuid;
  v_phone text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'برای رزرو باید شماره موبایل خود را با کد پیامکی تأیید کنید'; END IF;
  IF length(trim(coalesce(p_full_name,''))) < 3 THEN RAISE EXCEPTION 'نام و نام خانوادگی را کامل وارد کنید'; END IF;
  v_phone := regexp_replace(coalesce(p_phone,''), '[^0-9+]', '', 'g');
  IF length(v_phone) < 10 OR length(v_phone) > 15 THEN RAISE EXCEPTION 'شماره تماس معتبر وارد کنید'; END IF;
  IF regexp_replace(coalesce(auth.jwt() ->> 'phone',''), '[^0-9+]', '', 'g') <> v_phone THEN
    RAISE EXCEPTION 'شماره تأییدشده با شماره واردشده یکسان نیست';
  END IF;

  SELECT * INTO v_slot FROM public.denta_open_slots
  WHERE id = p_slot_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'این ساعت دیگر در دسترس نیست'; END IF;
  IF v_slot.status <> 'open' OR v_slot.slot_at <= now() THEN
    RAISE EXCEPTION 'این نوبت قبلاً رزرو شده یا دیگر در دسترس نیست';
  END IF;

  SELECT p.id INTO v_patient_id
  FROM public.patients p
  WHERE p.clinic_id = v_slot.clinic_id AND regexp_replace(coalesce(p.phone,''), '[^0-9+]', '', 'g') = v_phone
  ORDER BY p.created_at DESC LIMIT 1;

  IF v_patient_id IS NULL THEN
    INSERT INTO public.patients (clinic_id, full_name, phone)
    VALUES (v_slot.clinic_id, trim(p_full_name), v_phone)
    RETURNING id INTO v_patient_id;
  END IF;

  INSERT INTO public.appointments
    (clinic_id, patient_id, appointment_at, status, notes, dentist_id)
  VALUES
    (v_slot.clinic_id, v_patient_id, v_slot.slot_at, 'scheduled',
     'رزرو از طریق شکار نوبت خالی دنتا', v_slot.dentist_id)
  RETURNING id INTO v_appointment_id;

  UPDATE public.denta_open_slots
  SET status = 'claimed', claimed_patient_id = v_patient_id,
      appointment_id = v_appointment_id, claimed_at = now(), updated_at = now()
  WHERE id = p_slot_id AND status = 'open';

  IF NOT FOUND THEN RAISE EXCEPTION 'رزرو هم‌زمان انجام شد؛ لطفاً نوبت دیگری انتخاب کنید'; END IF;

  RETURN QUERY SELECT v_appointment_id, v_slot.clinic_name, v_slot.slot_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.denta_close_open_slot(p_slot_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE v_clinic uuid;
BEGIN
  SELECT clinic_id INTO v_clinic FROM public.denta_open_slots WHERE id = p_slot_id;
  IF v_clinic IS NULL THEN RAISE EXCEPTION 'ساعت خالی پیدا نشد'; END IF;
  IF auth.uid() IS NULL OR NOT (
    public.is_denta_super_admin()
    OR public.current_clinic_role(v_clinic) IN ('manager','secretary')
  ) THEN RAISE EXCEPTION 'اجازه لغو این ساعت را ندارید'; END IF;

  UPDATE public.denta_open_slots SET status = 'cancelled', updated_at = now()
  WHERE id = p_slot_id AND status = 'open';
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.denta_open_slot_report(p_clinic_id uuid)
RETURNS TABLE (open_count bigint, claimed_count bigint, platform_fees_toman bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT (
    public.is_denta_super_admin()
    OR public.current_clinic_role(p_clinic_id) IN ('manager','secretary')
  ) THEN RAISE EXCEPTION 'اجازه مشاهده گزارش را ندارید'; END IF;

  RETURN QUERY
  SELECT
    count(*) FILTER (WHERE s.status = 'open'),
    count(*) FILTER (WHERE s.status = 'claimed'),
    coalesce(sum(s.platform_fee_toman) FILTER (WHERE s.status = 'claimed'),0)::bigint
  FROM public.denta_open_slots s
  WHERE s.clinic_id = p_clinic_id;
END;
$$;

REVOKE ALL ON FUNCTION public.denta_create_open_slot(uuid,timestamptz,integer,text,text,bigint,uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.denta_claim_open_slot(uuid,text,text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.denta_close_open_slot(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.denta_open_slot_report(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.denta_create_open_slot(uuid,timestamptz,integer,text,text,bigint,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.denta_claim_open_slot(uuid,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.denta_close_open_slot(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.denta_open_slot_report(uuid) TO authenticated;

DO $
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'denta_open_slots'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.denta_open_slots;
  END IF;
END $;

COMMIT;
