-- Khalija central moderation controls, phase 2
-- Additive only; no business, member, booking, or capacity rows are deleted except
-- an explicitly selected membership row. RLS remains enabled.

create or replace function public.khalija_admin_set_business_status(
  p_business_id uuid,
  p_status text
)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_old_status text;
begin
  if not public.khalija_is_admin() then
    raise exception 'اجازه دسترسی ندارید';
  end if;
  if p_status not in ('approved','rejected','suspended') then
    raise exception 'وضعیت انتخاب‌شده معتبر نیست';
  end if;
  select status into v_old_status
  from public.khalija_businesses
  where id = p_business_id
  for update;
  if not found then
    raise exception 'کسب‌وکار پیدا نشد';
  end if;
  update public.khalija_businesses
  set status = p_status, is_verified = (p_status = 'approved'), updated_at = now()
  where id = p_business_id;
  insert into public.khalija_admin_audit_logs(actor_user_id,action,entity_type,entity_id,details)
  values(auth.uid(),'business_status_changed','business',p_business_id,
         jsonb_build_object('old_status',v_old_status,'new_status',p_status));
  return true;
end;
$$;

create or replace function public.khalija_admin_remove_member(p_member_id uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_member public.khalija_business_members%rowtype;
begin
  if not public.khalija_is_admin() then
    raise exception 'اجازه دسترسی ندارید';
  end if;
  select * into v_member
  from public.khalija_business_members
  where id = p_member_id
  for update;
  if not found then
    raise exception 'عضو موردنظر پیدا نشد';
  end if;
  delete from public.khalija_business_members where id = p_member_id;
  insert into public.khalija_admin_audit_logs(actor_user_id,action,entity_type,entity_id,details)
  values(auth.uid(),'member_removed','business_member',p_member_id,
         jsonb_build_object('business_id',v_member.business_id,'user_id',v_member.user_id,'role',v_member.role));
  return true;
end;
$$;

create or replace function public.khalija_admin_cancel_availability(p_availability_id uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_slot public.khalija_availability%rowtype;
begin
  if not public.khalija_is_admin() then
    raise exception 'اجازه دسترسی ندارید';
  end if;
  select * into v_slot
  from public.khalija_availability
  where id = p_availability_id
  for update;
  if not found then
    raise exception 'ظرفیت موردنظر پیدا نشد';
  end if;
  if exists (
    select 1 from public.khalija_bookings bk
    where bk.availability_id = p_availability_id
      and bk.status in ('pending','confirmed')
  ) then
    raise exception 'این ظرفیت رزرو فعال دارد؛ ابتدا رزرو آن را تعیین تکلیف کن';
  end if;
  if v_slot.status not in ('open','held') then
    raise exception 'فقط ظرفیت آزاد یا موقت قابل لغو است';
  end if;
  update public.khalija_availability set status='cancelled'
  where id=p_availability_id;
  insert into public.khalija_admin_audit_logs(actor_user_id,action,entity_type,entity_id,details)
  values(auth.uid(),'availability_cancelled','availability',p_availability_id,
         jsonb_build_object('business_id',v_slot.business_id,'previous_status',v_slot.status));
  return true;
end;
$$;

revoke all on function public.khalija_admin_set_business_status(uuid,text) from public, anon;
revoke all on function public.khalija_admin_remove_member(uuid) from public, anon;
revoke all on function public.khalija_admin_cancel_availability(uuid) from public, anon;
grant execute on function public.khalija_admin_set_business_status(uuid,text) to authenticated;
grant execute on function public.khalija_admin_remove_member(uuid) to authenticated;
grant execute on function public.khalija_admin_cancel_availability(uuid) to authenticated;
