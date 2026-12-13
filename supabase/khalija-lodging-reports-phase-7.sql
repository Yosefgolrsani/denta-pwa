-- Khalija lodging booking reports, phase 7
-- Apply only after lodging/map phase 17 and central admin phase 6.
-- RLS stays enabled; no existing booking or report rows are modified.

create table if not exists public.khalija_lodging_reports (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.khalija_lodging_bookings(id) on delete restrict,
  business_id uuid not null references public.khalija_businesses(id) on delete restrict,
  reason text not null check (reason in ('stay_issue','price_issue','no_show','conduct','other')),
  details text,
  status text not null default 'pending' check (status in ('pending','reviewed','dismissed','action_taken')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete set null,
  check (details is null or char_length(details) <= 1000),
  unique (booking_id)
);
create index if not exists khalija_lodging_reports_status_created_idx
  on public.khalija_lodging_reports(status, created_at desc);

alter table public.khalija_lodging_reports enable row level security;
revoke all on public.khalija_lodging_reports from anon, authenticated;
grant select, insert, update on public.khalija_lodging_reports to postgres, service_role;

create or replace function public.khalija_create_lodging_booking_report(
  p_booking_id uuid,
  p_customer_phone text,
  p_reason text,
  p_details text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_booking public.khalija_lodging_bookings%rowtype;
  v_phone_digits text := regexp_replace(translate(coalesce(p_customer_phone,''),'۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩','01234567890123456789'),'[^0-9]','','g');
  v_stored_phone_digits text;
  v_phone text;
  v_id uuid;
begin
  if p_booking_id is null then raise exception 'کد رزرو معتبر نیست'; end if;
  if p_reason is null or p_reason not in ('stay_issue','price_issue','no_show','conduct','other') then
    raise exception 'موضوع گزارش معتبر نیست';
  end if;
  if char_length(trim(coalesce(p_details,''))) > 1000 then
    raise exception 'توضیحات حداکثر ۱۰۰۰ نویسه باشد';
  end if;

  if length(v_phone_digits)=14 and left(v_phone_digits,4)='0098' then
    v_phone := '0'||substr(v_phone_digits,5);
  elsif length(v_phone_digits)=12 and left(v_phone_digits,2)='98' then
    v_phone := '0'||substr(v_phone_digits,3);
  elsif length(v_phone_digits)=10 and left(v_phone_digits,1)='9' then
    v_phone := '0'||v_phone_digits;
  else
    v_phone := v_phone_digits;
  end if;
  if v_phone !~ '^09[0-9]{9}$' then raise exception 'شماره همراه معتبر نیست'; end if;

  select * into v_booking
  from public.khalija_lodging_bookings
  where id=p_booking_id;
  if not found then raise exception 'رزرو با این کد و شماره همراه پیدا نشد'; end if;

  v_stored_phone_digits := regexp_replace(translate(coalesce(v_booking.guest_phone,''),'۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩','01234567890123456789'),'[^0-9]','','g');
  if length(v_stored_phone_digits)=14 and left(v_stored_phone_digits,4)='0098' then
    v_stored_phone_digits := '0'||substr(v_stored_phone_digits,5);
  elsif length(v_stored_phone_digits)=12 and left(v_stored_phone_digits,2)='98' then
    v_stored_phone_digits := '0'||substr(v_stored_phone_digits,3);
  elsif length(v_stored_phone_digits)=10 and left(v_stored_phone_digits,1)='9' then
    v_stored_phone_digits := '0'||v_stored_phone_digits;
  end if;
  if v_stored_phone_digits <> v_phone then
    raise exception 'رزرو با این کد و شماره همراه پیدا نشد';
  end if;

  insert into public.khalija_lodging_reports(booking_id,business_id,reason,details)
  values(p_booking_id,v_booking.business_id,p_reason,nullif(trim(coalesce(p_details,'')),''))
  returning id into v_id;

  insert into public.khalija_admin_audit_logs(actor_user_id,action,entity_type,entity_id,details)
  values(auth.uid(),'customer_lodging_report_submitted','lodging_report',v_id,jsonb_build_object('booking_id',p_booking_id));
  return v_id;
exception
  when unique_violation then
    raise exception 'برای این رزرو قبلاً گزارشی ثبت شده است';
end;
$$;
revoke all on function public.khalija_create_lodging_booking_report(uuid,text,text,text) from public;
grant execute on function public.khalija_create_lodging_booking_report(uuid,text,text,text) to anon, authenticated;

create or replace function public.khalija_admin_list_lodging_reports(
  p_status text default null,
  p_limit integer default 50,
  p_offset integer default 0
)
returns table (
  report_id uuid,
  booking_id uuid,
  business_id uuid,
  business_name text,
  customer_name text,
  customer_phone text,
  reason text,
  details text,
  report_status text,
  created_at timestamptz,
  unit_title text,
  check_in date,
  check_out date
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.khalija_is_admin() then raise exception 'اجازه دسترسی ندارید'; end if;
  if p_status is not null and p_status not in ('pending','reviewed','dismissed','action_taken') then
    raise exception 'فیلتر وضعیت معتبر نیست';
  end if;
  return query
    select r.id,r.booking_id,r.business_id,b.name,lb.guest_name,lb.guest_phone,
           r.reason,r.details,r.status,r.created_at,u.title,lb.check_in,lb.check_out
    from public.khalija_lodging_reports r
    join public.khalija_lodging_bookings lb on lb.id=r.booking_id
    join public.khalija_lodging_units u on u.id=lb.unit_id
    join public.khalija_businesses b on b.id=r.business_id
    where p_status is null or r.status=p_status
    order by r.created_at desc
    limit greatest(1,least(coalesce(p_limit,50),100))
    offset greatest(coalesce(p_offset,0),0);
end;
$$;

create or replace function public.khalija_admin_update_lodging_report_status(
  p_report_id uuid,
  p_status text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare v_old_status text;
begin
  if not public.khalija_is_admin() then raise exception 'اجازه دسترسی ندارید'; end if;
  if p_report_id is null or p_status is null or p_status not in ('reviewed','dismissed','action_taken') then
    raise exception 'وضعیت یا شناسه گزارش معتبر نیست';
  end if;
  select status into v_old_status
  from public.khalija_lodging_reports where id=p_report_id for update;
  if not found then raise exception 'گزارش پیدا نشد'; end if;
  update public.khalija_lodging_reports
  set status=p_status,reviewed_at=now(),reviewed_by=auth.uid()
  where id=p_report_id;
  insert into public.khalija_admin_audit_logs(actor_user_id,action,entity_type,entity_id,details)
  values(auth.uid(),'lodging_report_reviewed','lodging_report',p_report_id,
         jsonb_build_object('old_status',v_old_status,'new_status',p_status));
  return true;
end;
$$;
revoke all on function public.khalija_admin_list_lodging_reports(text,integer,integer) from public,anon;
revoke all on function public.khalija_admin_update_lodging_report_status(uuid,text) from public,anon;
grant execute on function public.khalija_admin_list_lodging_reports(text,integer,integer) to authenticated;
grant execute on function public.khalija_admin_update_lodging_report_status(uuid,text) to authenticated;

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
  if not public.khalija_is_admin() then raise exception 'اجازه دسترسی ندارید'; end if;
  select count(*),count(*) filter (where status='pending')
    into v_service_total,v_service_pending from public.khalija_bookings;
  select count(*),count(*) filter (where status='pending')
    into v_lodging_total,v_lodging_pending from public.khalija_lodging_bookings;
  return jsonb_build_object(
    'business_total',(select count(*) from public.khalija_businesses),
    'booking_total',v_service_total+v_lodging_total,
    'booking_pending',v_service_pending+v_lodging_pending,
    'service_booking_total',v_service_total,
    'lodging_booking_total',v_lodging_total,
    'lodging_booking_pending',v_lodging_pending,
    'capacity_open',(select count(*) from public.khalija_availability where status='open' and starts_at>now()),
    'reports_pending',
      (select count(*) from public.khalija_reports where status='pending')+
      (select count(*) from public.khalija_lodging_reports where status='pending')
  );
end;
$$;
revoke all on function public.khalija_admin_dashboard_summary() from public,anon;
grant execute on function public.khalija_admin_dashboard_summary() to authenticated;
