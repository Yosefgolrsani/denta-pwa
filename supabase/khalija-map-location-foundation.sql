-- Khalija map location foundation.
-- Additive migration only. Existing records and Denta tables remain untouched.
-- IMPORTANT: the existing 11-argument registration RPC is intentionally retained
-- for backward compatibility. This migration adds a separate 13-argument overload;
-- the current Khalija registration form sends all 13 named arguments.
-- RLS stays enabled; only the existing registration SECURITY DEFINER RPC can
-- write coordinates during registration. Public reads remain limited by existing
-- khalija_businesses policies (approved businesses only).

alter table public.khalija_businesses
  add column if not exists location_lat double precision,
  add column if not exists location_lng double precision;

do $$
begin
  if not exists (select 1 from pg_constraint where conname='khalija_businesses_location_lat_range' and conrelid='public.khalija_businesses'::regclass) then
    alter table public.khalija_businesses add constraint khalija_businesses_location_lat_range
      check (location_lat is null or location_lat between -90 and 90);
  end if;
  if not exists (select 1 from pg_constraint where conname='khalija_businesses_location_lng_range' and conrelid='public.khalija_businesses'::regclass) then
    alter table public.khalija_businesses add constraint khalija_businesses_location_lng_range
      check (location_lng is null or location_lng between -180 and 180);
  end if;
  if not exists (select 1 from pg_constraint where conname='khalija_businesses_location_pair' and conrelid='public.khalija_businesses'::regclass) then
    alter table public.khalija_businesses add constraint khalija_businesses_location_pair
      check ((location_lat is null and location_lng is null) or (location_lat is not null and location_lng is not null));
  end if;
end $$;

create index if not exists khalija_businesses_approved_map_idx
  on public.khalija_businesses (location_lat, location_lng)
  where status='approved' and location_lat is not null and location_lng is not null;

-- A distinct overload is created: PostgreSQL cannot change the argument list
-- of the existing 11-argument function with CREATE OR REPLACE. Do not drop the
-- legacy overload; older clients may still call it.
create or replace function public.khalija_register_business(
  p_name text,
  p_slug text,
  p_category_slug text,
  p_province text,
  p_city text,
  p_neighborhood text,
  p_address text,
  p_owner_name text,
  p_phone text,
  p_services text[],
  p_description text,
  p_location_lat double precision,
  p_location_lng double precision
)
returns uuid
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_auth_phone text;
  v_phone_confirmed_at timestamptz;
  v_category_id uuid;
  v_business_id uuid;
  v_service text;
begin
  if v_user_id is null then
    raise exception 'برای ثبت کسب‌وکار ابتدا وارد حساب شو.' using errcode='28000';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_user_id::text,0));

  if exists(select 1 from public.khalija_businesses b where b.owner_user_id=v_user_id)
     or exists(select 1 from public.khalija_business_members m where m.user_id=v_user_id and m.role='manager') then
    raise exception 'این حساب قبلاً یک کسب‌وکار ثبت کرده است. هر حساب فقط مجاز به ثبت یک کسب‌وکار است.' using errcode='23505';
  end if;

  select u.phone,u.phone_confirmed_at into v_auth_phone,v_phone_confirmed_at
  from auth.users u where u.id=v_user_id;

  if v_auth_phone is null or v_phone_confirmed_at is null then
    raise exception 'شماره موبایل حساب هنوز تأیید نشده است.' using errcode='28000';
  end if;
  if p_phone is distinct from v_auth_phone then
    raise exception 'شماره ثبت‌شده با شماره تأییدشده حساب یکسان نیست.' using errcode='22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(regexp_replace(v_auth_phone,'[^0-9]','','g'),1));
  if exists(
    select 1 from public.khalija_businesses b
    where regexp_replace(coalesce(b.phone,''),'[^0-9]','','g')=regexp_replace(v_auth_phone,'[^0-9]','','g')
      and b.owner_user_id<>v_user_id
  ) then
    raise exception 'این شماره موبایل قبلاً برای کسب‌وکار دیگری ثبت شده است.' using errcode='23505';
  end if;

  if nullif(trim(p_name),'') is null or nullif(trim(p_slug),'') is null
     or nullif(trim(p_province),'') is null or nullif(trim(p_city),'') is null
     or nullif(trim(p_owner_name),'') is null then
    raise exception 'لطفاً همه فیلدهای ضروری را تکمیل کن.' using errcode='22023';
  end if;

  if (p_location_lat is null) <> (p_location_lng is null)
     or (p_location_lat is not null and (p_location_lat < -90 or p_location_lat > 90))
     or (p_location_lng is not null and (p_location_lng < -180 or p_location_lng > 180)) then
    raise exception 'موقعیت مکانی معتبر نیست.' using errcode='22023';
  end if;

  select c.id into v_category_id from public.khalija_categories c
  where c.slug=p_category_slug and c.is_active=true limit 1;
  if v_category_id is null then
    raise exception 'دسته‌بندی انتخاب‌شده معتبر نیست.' using errcode='22023';
  end if;

  insert into public.khalija_businesses(
    owner_user_id,owner_name,name,slug,category_id,province,city,neighborhood,address,
    phone,description,status,is_verified,location_lat,location_lng
  ) values (
    v_user_id,trim(p_owner_name),trim(p_name),trim(p_slug),v_category_id,trim(p_province),
    trim(p_city),nullif(trim(coalesce(p_neighborhood,'')),''),nullif(trim(coalesce(p_address,'')),''),
    v_auth_phone,nullif(trim(coalesce(p_description,'')),''),'pending',false,
    p_location_lat,p_location_lng
  ) returning id into v_business_id;

  if coalesce(array_length(p_services,1),0)>0 then
    foreach v_service in array p_services loop
      if nullif(trim(v_service),'') is not null then
        insert into public.khalija_services(business_id,title,is_active)
        values(v_business_id,trim(v_service),true);
      end if;
    end loop;
  end if;
  return v_business_id;
end;
$$;

revoke all on function public.khalija_register_business(text,text,text,text,text,text,text,text,text,text[],text,double precision,double precision) from public,anon;
grant execute on function public.khalija_register_business(text,text,text,text,text,text,text,text,text,text[],text,double precision,double precision) to authenticated;

alter table public.khalija_businesses enable row level security;
