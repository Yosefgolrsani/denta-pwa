-- Khalija: secure manager-only capacity creation.
-- Additive migration. Keeps RLS enabled and preserves existing capacity records.

create or replace function public.khalija_create_availability(
  p_business_id uuid,
  p_service_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_price_amount bigint default null,
  p_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_availability_id uuid;
begin
  if v_user_id is null then
    raise exception 'برای ثبت ظرفیت ابتدا وارد حساب مدیر شو.' using errcode = '28000';
  end if;

  if not exists (
    select 1
    from public.khalija_businesses b
    where b.id = p_business_id
      and b.owner_user_id = v_user_id
  ) and not exists (
    select 1
    from public.khalija_business_members m
    where m.business_id = p_business_id
      and m.user_id = v_user_id
      and m.role = 'manager'
  ) then
    raise exception 'اجازه ثبت ظرفیت برای این کسب‌وکار را نداری.' using errcode = '42501';
  end if;

  if p_service_id is null or not exists (
    select 1
    from public.khalija_services s
    where s.id = p_service_id
      and s.business_id = p_business_id
      and s.is_active = true
  ) then
    raise exception 'خدمت انتخاب‌شده معتبر یا فعال نیست.' using errcode = '22023';
  end if;

  if p_starts_at is null or p_ends_at is null
     or p_ends_at <= p_starts_at
     or p_starts_at <= now() then
    raise exception 'زمان شروع باید در آینده و قبل از زمان پایان باشد.' using errcode = '22023';
  end if;

  if p_price_amount is not null and p_price_amount < 0 then
    raise exception 'قیمت نمی‌تواند منفی باشد.' using errcode = '22023';
  end if;

  if length(coalesce(p_note, '')) > 500 then
    raise exception 'توضیحات حداکثر ۵۰۰ نویسه باشد.' using errcode = '22023';
  end if;

  insert into public.khalija_availability (
    business_id, service_id, starts_at, ends_at, price_amount, note, status
  ) values (
    p_business_id, p_service_id, p_starts_at, p_ends_at,
    p_price_amount, nullif(trim(coalesce(p_note, '')), ''), 'open'
  )
  returning id into v_availability_id;

  return v_availability_id;
end;
$$;

revoke all on function public.khalija_create_availability(uuid, uuid, timestamptz, timestamptz, bigint, text) from public;
revoke all on function public.khalija_create_availability(uuid, uuid, timestamptz, timestamptz, bigint, text) from anon;
grant execute on function public.khalija_create_availability(uuid, uuid, timestamptz, timestamptz, bigint, text) to authenticated;

-- Capacity writes go only through the validated function above.
revoke insert on table public.khalija_availability from anon, authenticated;

-- Explicitly preserve row-level security.
alter table public.khalija_availability enable row level security;
