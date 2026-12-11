-- جزئیات امن کسب‌وکار برای پنل مدیر اصلی خالی‌جا
-- RLS روی همه جدول‌ها روشن باقی می‌ماند؛ این تابع فقط برای مدیر اصلی قابل اجراست.
CREATE OR REPLACE FUNCTION public.khalija_admin_business_details(
    p_business_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_result JSONB;
BEGIN
    IF NOT public.khalija_is_admin() THEN
        RAISE EXCEPTION 'اجازه دسترسی ندارید';
    END IF;

    SELECT jsonb_build_object(
        'business', to_jsonb(b),
        'category', to_jsonb(c),
        'services', COALESCE((
            SELECT jsonb_agg(to_jsonb(s) ORDER BY s.created_at)
            FROM public.khalija_services AS s
            WHERE s.business_id = b.id
        ), '[]'::jsonb),
        'availability', COALESCE((
            SELECT jsonb_agg(to_jsonb(a) ORDER BY a.starts_at)
            FROM (
                SELECT id, service_id, starts_at, ends_at,
                       price_amount, status, note, created_at
                FROM public.khalija_availability
                WHERE business_id = b.id
                ORDER BY starts_at
                LIMIT 30
            ) AS a
        ), '[]'::jsonb),
        'availability_counts', jsonb_build_object(
            'total', (SELECT count(*) FROM public.khalija_availability WHERE business_id = b.id),
            'open', (SELECT count(*) FROM public.khalija_availability WHERE business_id = b.id AND status = 'open'),
            'booked', (SELECT count(*) FROM public.khalija_availability WHERE business_id = b.id AND status = 'booked'),
            'cancelled', (SELECT count(*) FROM public.khalija_availability WHERE business_id = b.id AND status = 'cancelled')
        )
    )
    INTO v_result
    FROM public.khalija_businesses AS b
    LEFT JOIN public.khalija_categories AS c ON c.id = b.category_id
    WHERE b.id = p_business_id;

    IF v_result IS NULL THEN
        RAISE EXCEPTION 'کسب‌وکار موردنظر پیدا نشد';
    END IF;

    RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.khalija_admin_business_details(UUID)
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.khalija_admin_business_details(UUID)
TO authenticated;
