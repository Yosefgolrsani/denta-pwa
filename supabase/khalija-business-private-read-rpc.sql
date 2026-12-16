-- Secure, self-scoped business details for the authenticated business owner or manager.
-- RLS remains enabled. This function returns only fields required by the business panel.

CREATE OR REPLACE FUNCTION public.khalija_my_business_details()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT jsonb_build_object(
    'id', b.id,
    'name', b.name,
    'status', b.status,
    'is_verified', b.is_verified,
    'phone', b.phone,
    'province', b.province,
    'city', b.city,
    'owner_name', b.owner_name,
    'created_at', b.created_at,
    'location_lat', b.location_lat,
    'location_lng', b.location_lng
  )
  FROM public.khalija_businesses AS b
  WHERE
    b.owner_user_id = (SELECT auth.uid())
    OR EXISTS (
      SELECT 1
      FROM public.khalija_business_members AS m
      WHERE m.business_id = b.id
        AND m.user_id = (SELECT auth.uid())
        AND m.role = 'manager'
    )
  ORDER BY
    CASE WHEN b.owner_user_id = (SELECT auth.uid()) THEN 0 ELSE 1 END,
    b.created_at DESC
  LIMIT 1;
$function$;

REVOKE ALL ON FUNCTION public.khalija_my_business_details() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.khalija_my_business_details() FROM anon;
GRANT EXECUTE ON FUNCTION public.khalija_my_business_details() TO authenticated;
