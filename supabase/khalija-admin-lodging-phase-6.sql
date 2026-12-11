-- Khalija central admin lodging visibility, phase 6
-- Apply only after the independent Khalija project has phases A-E installed.
-- Read-only admin listing; RLS remains enabled and no rows are modified.

create or replace function public.khalija_admin_list_lodging_bookings(
  p_status text default null,
  p_limit integer default 50,
  p_offset integer default 0
)
returns table (
  booking_id uuid,
  business_id uuid,
  business_name text,
  unit_title text,
  check_in date,
  check_out date,
  quantity integer,
  guest_count integer,
  guest_name text,
  guest_phone text,
  total_amount bigint,
  booking_status text,
  hold_expires_at timestamptz,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.khalija_is_admin() then
    raise exception 'اجازه دسترسی ندارید';
  end if;
  if p_status is not null and p_status not in ('pending','confirmed','cancelled','expired') then
    raise exception 'فیلتر وضعیت معتبر نیست';
  end if;

  return query
    select lb.id, lb.business_id, b.name, u.title,
           lb.check_in, lb.check_out, lb.quantity, lb.guest_count,
           lb.guest_name, lb.guest_phone, lb.total_amount,
           lb.status, lb.hold_expires_at, lb.created_at
    from public.khalija_lodging_bookings lb
    join public.khalija_businesses b on b.id = lb.business_id
    join public.khalija_lodging_units u on u.id = lb.unit_id
    where p_status is null or lb.status = p_status
    order by lb.created_at desc
    limit greatest(1, least(coalesce(p_limit,50),100))
    offset greatest(coalesce(p_offset,0),0);
end;
$$;

revoke all on function public.khalija_admin_list_lodging_bookings(text,integer,integer) from public, anon;
grant execute on function public.khalija_admin_list_lodging_bookings(text,integer,integer) to authenticated;

create or replace function public.khalija_admin_dashboard_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_service_total bigint;
  v_service_pending bigint;
  v_lodging_total bigint;
  v_lodging_pending bigint;
begin
  if not public.khalija_is_admin() then
    raise exception 'اجازه دسترسی ندارید';
  end if;

  select count(*), count(*) filter (where status='pending')
    into v_service_total, v_service_pending
    from public.khalija_bookings;
  select count(*), count(*) filter (where status='pending')
    into v_lodging_total, v_lodging_pending
    from public.khalija_lodging_bookings;

  return jsonb_build_object(
    'business_total',(select count(*) from public.khalija_businesses),
    'booking_total',v_service_total + v_lodging_total,
    'booking_pending',v_service_pending + v_lodging_pending,
    'service_booking_total',v_service_total,
    'lodging_booking_total',v_lodging_total,
    'lodging_booking_pending',v_lodging_pending,
    'capacity_open',(select count(*) from public.khalija_availability where status='open' and starts_at>now()),
    'reports_pending',(select count(*) from public.khalija_reports where status='pending')
  );
end;
$$;

revoke all on function public.khalija_admin_dashboard_summary() from public, anon;
grant execute on function public.khalija_admin_dashboard_summary() to authenticated;
