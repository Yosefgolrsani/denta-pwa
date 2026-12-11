-- Khalija admin completion phase 1
-- Additive only: no existing business, booking, service, capacity, or user rows are deleted.
-- RLS is kept enabled. Apply only after reviewing this migration in Supabase.

create table if not exists public.khalija_admin_audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid references auth.users(id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists khalija_admin_audit_logs_created_idx
  on public.khalija_admin_audit_logs(created_at desc);
alter table public.khalija_admin_audit_logs enable row level security;
revoke all on public.khalija_admin_audit_logs from anon, authenticated;
grant select, insert on public.khalija_admin_audit_logs to postgres, service_role;

create or replace function public.khalija_admin_list_bookings(
  p_status text default null,
  p_limit integer default 50,
  p_offset integer default 0
)
returns table (
  booking_id uuid,
  business_id uuid,
  business_name text,
  service_title text,
  starts_at timestamptz,
  ends_at timestamptz,
  customer_name text,
  customer_phone text,
  customer_note text,
  booking_status text,
  created_at timestamptz
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.khalija_is_admin() then
    raise exception 'اجازه دسترسی ندارید';
  end if;
  if p_status is not null and p_status not in ('pending','confirmed','cancelled') then
    raise exception 'فیلتر وضعیت معتبر نیست';
  end if;
  return query
    select bk.id, bk.business_id, b.name, s.title, a.starts_at, a.ends_at,
           bk.customer_name, bk.customer_phone, bk.customer_note, bk.status, bk.created_at
    from public.khalija_bookings bk
    join public.khalija_businesses b on b.id = bk.business_id
    left join public.khalija_services s on s.id = bk.service_id
    left join public.khalija_availability a on a.id = bk.availability_id
    where p_status is null or bk.status = p_status
    order by bk.created_at desc
    limit greatest(1, least(coalesce(p_limit,50),100))
    offset greatest(coalesce(p_offset,0),0);
end;
$$;

create or replace function public.khalija_admin_list_availability(
  p_business_id uuid default null,
  p_status text default null,
  p_limit integer default 50,
  p_offset integer default 0
)
returns table (
  availability_id uuid,
  business_id uuid,
  business_name text,
  service_title text,
  starts_at timestamptz,
  ends_at timestamptz,
  price_amount bigint,
  capacity_total integer,
  capacity_remaining integer,
  availability_status text,
  note text,
  created_at timestamptz
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.khalija_is_admin() then
    raise exception 'اجازه دسترسی ندارید';
  end if;
  if p_status is not null and p_status not in ('open','held','booked','cancelled') then
    raise exception 'فیلتر وضعیت معتبر نیست';
  end if;
  return query
    select a.id, a.business_id, b.name, s.title, a.starts_at, a.ends_at,
           a.price_amount, a.capacity_total, a.capacity_remaining, a.status, a.note, a.created_at
    from public.khalija_availability a
    join public.khalija_businesses b on b.id = a.business_id
    left join public.khalija_services s on s.id = a.service_id
    where (p_business_id is null or a.business_id = p_business_id)
      and (p_status is null or a.status = p_status)
    order by a.starts_at desc
    limit greatest(1, least(coalesce(p_limit,50),100))
    offset greatest(coalesce(p_offset,0),0);
end;
$$;

create or replace function public.khalija_admin_list_members(
  p_business_id uuid default null,
  p_limit integer default 50,
  p_offset integer default 0
)
returns table (
  member_id uuid,
  business_id uuid,
  business_name text,
  user_id uuid,
  member_role text,
  created_at timestamptz
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.khalija_is_admin() then
    raise exception 'اجازه دسترسی ندارید';
  end if;
  return query
    select m.id, m.business_id, b.name, m.user_id, m.role, m.created_at
    from public.khalija_business_members m
    join public.khalija_businesses b on b.id = m.business_id
    where p_business_id is null or m.business_id = p_business_id
    order by m.created_at desc
    limit greatest(1, least(coalesce(p_limit,50),100))
    offset greatest(coalesce(p_offset,0),0);
end;
$$;

create or replace function public.khalija_admin_set_member_role(
  p_business_id uuid,
  p_user_id uuid,
  p_role text
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_member_id uuid;
begin
  if not public.khalija_is_admin() then
    raise exception 'اجازه دسترسی ندارید';
  end if;
  if p_role not in ('manager','staff') then
    raise exception 'نقش انتخاب‌شده معتبر نیست';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception 'کاربر موردنظر پیدا نشد';
  end if;
  if not exists (select 1 from public.khalija_businesses b where b.id = p_business_id) then
    raise exception 'کسب‌وکار موردنظر پیدا نشد';
  end if;

  insert into public.khalija_business_members(business_id,user_id,role)
  values (p_business_id,p_user_id,p_role)
  on conflict (business_id,user_id) do update set role = excluded.role
  returning id into v_member_id;

  insert into public.khalija_admin_audit_logs(actor_user_id,action,entity_type,entity_id,details)
  values (auth.uid(),'member_role_set','business_member',v_member_id,
          jsonb_build_object('business_id',p_business_id,'user_id',p_user_id,'role',p_role));
  return v_member_id;
end;
$$;

create or replace function public.khalija_admin_list_audit_logs(
  p_limit integer default 50,
  p_offset integer default 0
)
returns table (
  log_id uuid,
  actor_user_id uuid,
  action text,
  entity_type text,
  entity_id uuid,
  details jsonb,
  created_at timestamptz
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.khalija_is_admin() then
    raise exception 'اجازه دسترسی ندارید';
  end if;
  return query
    select l.id,l.actor_user_id,l.action,l.entity_type,l.entity_id,l.details,l.created_at
    from public.khalija_admin_audit_logs l
    order by l.created_at desc
    limit greatest(1, least(coalesce(p_limit,50),100))
    offset greatest(coalesce(p_offset,0),0);
end;
$$;

create or replace function public.khalija_admin_update_booking_status(
  p_booking_id uuid,
  p_new_status text
)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_booking public.khalija_bookings%rowtype;
begin
  if not public.khalija_is_admin() then
    raise exception 'اجازه دسترسی ندارید';
  end if;
  if p_new_status not in ('confirmed','cancelled') then
    raise exception 'وضعیت درخواستی معتبر نیست';
  end if;
  select * into v_booking
  from public.khalija_bookings
  where id = p_booking_id
  for update;
  if not found then
    raise exception 'رزرو پیدا نشد';
  end if;
  if v_booking.status = 'cancelled' then
    raise exception 'این رزرو قبلاً لغو شده است';
  end if;
  if p_new_status = 'confirmed' and v_booking.status <> 'pending' then
    raise exception 'فقط رزرو در انتظار را می‌توان تأیید کرد';
  end if;

  update public.khalija_bookings
  set status = p_new_status, updated_at = now()
  where id = p_booking_id;

  if p_new_status = 'cancelled' then
    update public.khalija_availability
    set status = case when starts_at > now() then 'open' else 'cancelled' end
    where id = v_booking.availability_id and status = 'booked';
  end if;

  insert into public.khalija_admin_audit_logs(actor_user_id,action,entity_type,entity_id,details)
  values (auth.uid(),'booking_status_changed','booking',p_booking_id,
          jsonb_build_object('old_status',v_booking.status,'new_status',p_new_status));
  return p_new_status;
end;
$$;

create or replace function public.khalija_review_business(p_business_id uuid, p_decision text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  affected_rows integer;
begin
  if not public.khalija_is_admin() then
    raise exception 'اجازه دسترسی ندارید';
  end if;
  if p_decision not in ('approved','rejected') then
    raise exception 'تصمیم نامعتبر است';
  end if;
  update public.khalija_businesses
  set status = p_decision, is_verified = (p_decision = 'approved')
  where id = p_business_id and status = 'pending';
  get diagnostics affected_rows = row_count;
  if affected_rows = 0 then
    raise exception 'درخواست پیدا نشد یا قبلاً بررسی شده است';
  end if;
  insert into public.khalija_admin_audit_logs(actor_user_id,action,entity_type,entity_id,details)
  values (auth.uid(),'business_reviewed','business',p_business_id,
          jsonb_build_object('decision',p_decision));
  return true;
end;
$$;

revoke all on function public.khalija_admin_list_bookings(text,integer,integer) from public, anon;
revoke all on function public.khalija_admin_list_availability(uuid,text,integer,integer) from public, anon;
revoke all on function public.khalija_admin_list_members(uuid,integer,integer) from public, anon;
revoke all on function public.khalija_admin_set_member_role(uuid,uuid,text) from public, anon;
revoke all on function public.khalija_admin_list_audit_logs(integer,integer) from public, anon;
revoke all on function public.khalija_admin_update_booking_status(uuid,text) from public, anon;
revoke all on function public.khalija_review_business(uuid,text) from public, anon;

grant execute on function public.khalija_admin_list_bookings(text,integer,integer) to authenticated;
grant execute on function public.khalija_admin_list_availability(uuid,text,integer,integer) to authenticated;
grant execute on function public.khalija_admin_list_members(uuid,integer,integer) to authenticated;
grant execute on function public.khalija_admin_set_member_role(uuid,uuid,text) to authenticated;
grant execute on function public.khalija_admin_list_audit_logs(integer,integer) to authenticated;
grant execute on function public.khalija_admin_update_booking_status(uuid,text) to authenticated;
grant execute on function public.khalija_review_business(uuid,text) to authenticated;

alter table public.khalija_admin_audit_logs enable row level security;
