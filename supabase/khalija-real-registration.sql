-- Khalija: secure real business registration from a verified manager session.
-- Additive only: preserves existing records and leaves RLS enabled.
alter table public.khalija_businesses
  add column if not exists owner_name text;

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
  p_services text[] default '{}',
  p_description text default null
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
    raise exception 'برای ثبت کسب‌وکار ابتدا وارد حساب شو.' using errcode = '28000';
  end if;

  select u.phone, u.phone_confirmed_at
    into v_auth_phone, v_phone_confirmed_at
  from auth.users u
  where u.id = v_user_id;

  if v_auth_phone is null or v_phone_confirmed_at is null then
    raise exception 'شماره موبایل حساب هنوز تأیید نشده است.' using errcode = '28000';
  end if;

  if p_phone is distinct from v_auth_phone then
    raise exception 'شماره ثبت‌شده با شماره تأییدشده حساب یکسان نیست.' using errcode = '22023';
  end if;

  if nullif(trim(p_name), '') is null
     or nullif(trim(p_slug), '') is null
     or nullif(trim(p_province), '') is null
     or nullif(trim(p_city), '') is null
     or nullif(trim(p_owner_name), '') is null then
    raise exception 'لطفاً همه فیلدهای ضروری را تکمیل کن.' using errcode = '22023';
  end if;

  select c.id into v_category_id
  from public.khalija_categories c
  where c.slug = p_category_slug and c.is_active = true
  limit 1;

  if v_category_id is null then
    raise exception 'دسته‌بندی انتخاب‌شده معتبر نیست.' using errcode = '22023';
  end if;

  insert into public.khalija_businesses (
    owner_user_id, owner_name, name, slug, category_id,
    province, city, neighborhood, address, phone, description,
    status, is_verified
  ) values (
    v_user_id, trim(p_owner_name), trim(p_name), trim(p_slug), v_category_id,
    trim(p_province), trim(p_city), nullif(trim(coalesce(p_neighborhood,'')), ''),
    nullif(trim(coalesce(p_address,'')), ''), v_auth_phone,
    nullif(trim(coalesce(p_description,'')), ''),
    'pending', false
  )
  returning id into v_business_id;

  if coalesce(array_length(p_services, 1), 0) > 0 then
    foreach v_service in array p_services loop
      if nullif(trim(v_service), '') is not null then
        insert into public.khalija_services (business_id, title, is_active)
        values (v_business_id, trim(v_service), true);
      end if;
    end loop;
  end if;

  return v_business_id;
end;
$$;

revoke all on function public.khalija_register_business(text,text,text,text,text,text,text,text,text,text[],text) from public;
revoke all on function public.khalija_register_business(text,text,text,text,text,text,text,text,text,text[],text) from anon;
grant execute on function public.khalija_register_business(text,text,text,text,text,text,text,text,text,text[],text) to authenticated;

alter table public.khalija_businesses enable row level security;
alter table public.khalija_services enable row level security;
