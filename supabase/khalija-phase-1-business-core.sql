-- جاخالی دنتا | فاز ۱: هسته کسب‌وکارها و ظرفیت‌ها
-- این فایل فقط ساختار مستقل Khalija را ایجاد می‌کند؛ هیچ جدول یا داده قدیمی Denta را حذف/تغییر نمی‌دهد.
-- اجرای این فایل در Supabase SQL Editor جداگانه و پس از بازبینی انجام شود.
-- RLS برای تمام جدول‌های این فاز فعال می‌ماند.

create extension if not exists pgcrypto;

create table if not exists public.khalija_categories (
  id uuid primary key default gen_random_uuid(),
  name_fa text not null,
  slug text not null unique,
  icon text,
  sort_order integer not null default 100,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.khalija_businesses (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete restrict,
  name text not null,
  slug text not null unique,
  category_id uuid not null references public.khalija_categories(id) on delete restrict,
  province text not null,
  city text not null,
  neighborhood text,
  address text,
  phone text not null,
  description text,
  logo_url text,
  cover_url text,
  status text not null default 'pending'
    check (status in ('pending','approved','rejected','suspended')),
  is_verified boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);


-- مالک عادی اجازه تأیید یا تعلیق کسب‌وکار و تغییر نشان تأیید را ندارد.
-- این فیلدها فقط از مسیر مدیریتی امنِ سرور (service_role) تغییر می‌کنند.
create or replace function public.khalija_protect_moderation_fields()
returns trigger language plpgsql as $$
begin
  if auth.uid() is not null
     and (new.status is distinct from old.status
       or new.is_verified is distinct from old.is_verified) then
    raise exception 'تغییر وضعیت تأیید فقط از مسیر مدیریت مجاز است';
  end if;
  return new;
end;
$$;

drop trigger if exists khalija_businesses_protect_moderation on public.khalija_businesses;
create trigger khalija_businesses_protect_moderation
before update on public.khalija_businesses
for each row execute function public.khalija_protect_moderation_fields();

create table if not exists public.khalija_business_members (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.khalija_businesses(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'staff' check (role in ('manager','staff')),
  created_at timestamptz not null default now(),
  unique (business_id, user_id)
);

create table if not exists public.khalija_services (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.khalija_businesses(id) on delete cascade,
  title text not null,
  description text,
  duration_minutes integer check (duration_minutes is null or duration_minutes between 5 and 1440),
  price_amount bigint check (price_amount is null or price_amount >= 0),
  price_unit text not null default 'تومان',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.khalija_availability (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.khalija_businesses(id) on delete cascade,
  service_id uuid references public.khalija_services(id) on delete set null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  price_amount bigint check (price_amount is null or price_amount >= 0),
  status text not null default 'open' check (status in ('open','held','booked','cancelled')),
  note text,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

create index if not exists khalija_businesses_public_idx
  on public.khalija_businesses(status, province, city, category_id);
create index if not exists khalija_members_user_idx
  on public.khalija_business_members(user_id, business_id);
create index if not exists khalija_services_business_idx
  on public.khalija_services(business_id, is_active);
create index if not exists khalija_availability_search_idx
  on public.khalija_availability(starts_at, status, business_id);

create or replace function public.khalija_set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists khalija_businesses_updated_at on public.khalija_businesses;
create trigger khalija_businesses_updated_at
before update on public.khalija_businesses
for each row execute function public.khalija_set_updated_at();

drop trigger if exists khalija_services_updated_at on public.khalija_services;
create trigger khalija_services_updated_at
before update on public.khalija_services
for each row execute function public.khalija_set_updated_at();

alter table public.khalija_categories enable row level security;
alter table public.khalija_businesses enable row level security;
alter table public.khalija_business_members enable row level security;
alter table public.khalija_services enable row level security;
alter table public.khalija_availability enable row level security;

-- دسته‌بندی‌های فعال برای همه قابل مشاهده‌اند.
drop policy if exists khalija_categories_public_read on public.khalija_categories;
create policy khalija_categories_public_read
on public.khalija_categories for select
to anon, authenticated
using (is_active = true);

-- فقط کسب‌وکارهای تأییدشده عمومی هستند؛ مالک، کسب‌وکار خودش را می‌بیند.
drop policy if exists khalija_businesses_public_read on public.khalija_businesses;
create policy khalija_businesses_public_read
on public.khalija_businesses for select
to anon, authenticated
using (
  status = 'approved'
  or owner_user_id = (select auth.uid())
  or exists (
    select 1 from public.khalija_business_members m
    where m.business_id = khalija_businesses.id and m.user_id = (select auth.uid())
  )
);

drop policy if exists khalija_businesses_owner_insert on public.khalija_businesses;
create policy khalija_businesses_owner_insert
on public.khalija_businesses for insert
to authenticated
with check (owner_user_id = (select auth.uid()) and status = 'pending' and is_verified = false);

drop policy if exists khalija_businesses_owner_update on public.khalija_businesses;
create policy khalija_businesses_owner_update
on public.khalija_businesses for update
to authenticated
using (owner_user_id = (select auth.uid()))
with check (owner_user_id = (select auth.uid()));

-- اعضا فقط عضویت خود یا اعضای کسب‌وکار خود را می‌بینند؛ مدیریت اعضا با مالک است.
drop policy if exists khalija_members_read on public.khalija_business_members;
create policy khalija_members_read
on public.khalija_business_members for select
to authenticated
using (
  user_id = (select auth.uid())
  or exists (
    select 1 from public.khalija_businesses b
    where b.id = business_id and b.owner_user_id = (select auth.uid())
  )
);

drop policy if exists khalija_members_owner_manage on public.khalija_business_members;
create policy khalija_members_owner_manage
on public.khalija_business_members for all
to authenticated
using (
  exists (
    select 1 from public.khalija_businesses b
    where b.id = business_id and b.owner_user_id = (select auth.uid())
  )
)
with check (
  exists (
    select 1 from public.khalija_businesses b
    where b.id = business_id and b.owner_user_id = (select auth.uid())
  )
);

-- مدیر کسب‌وکار و اعضای manager می‌توانند خدمات را مدیریت کنند.
drop policy if exists khalija_services_public_read on public.khalija_services;
create policy khalija_services_public_read
on public.khalija_services for select
to anon, authenticated
using (
  (is_active = true and exists (
    select 1 from public.khalija_businesses b
    where b.id = business_id and b.status = 'approved'
  ))
  or exists (
    select 1 from public.khalija_businesses b
    where b.id = business_id and b.owner_user_id = (select auth.uid())
  )
  or exists (
    select 1 from public.khalija_business_members m
    where m.business_id = khalija_services.business_id and m.user_id = (select auth.uid()) and m.role = 'manager'
  )
);

drop policy if exists khalija_services_manager_manage on public.khalija_services;
create policy khalija_services_manager_manage
on public.khalija_services for all
to authenticated
using (
  exists (
    select 1 from public.khalija_businesses b
    where b.id = business_id and b.owner_user_id = (select auth.uid())
  )
  or exists (
    select 1 from public.khalija_business_members m
    where m.business_id = khalija_services.business_id and m.user_id = (select auth.uid()) and m.role = 'manager'
  )
)
with check (
  exists (
    select 1 from public.khalija_businesses b
    where b.id = business_id and b.owner_user_id = (select auth.uid())
  )
  or exists (
    select 1 from public.khalija_business_members m
    where m.business_id = khalija_services.business_id and m.user_id = (select auth.uid()) and m.role = 'manager'
  )
);

-- ظرفیت‌های آزادِ آینده برای جست‌وجوی عمومی؛ مدیریت فقط برای مالک/مدیر.
drop policy if exists khalija_availability_public_read on public.khalija_availability;
create policy khalija_availability_public_read
on public.khalija_availability for select
to anon, authenticated
using (
  (status = 'open' and starts_at > now() and exists (
    select 1 from public.khalija_businesses b
    where b.id = business_id and b.status = 'approved'
  ))
  or exists (
    select 1 from public.khalija_businesses b
    where b.id = business_id and b.owner_user_id = (select auth.uid())
  )
  or exists (
    select 1 from public.khalija_business_members m
    where m.business_id = khalija_availability.business_id and m.user_id = (select auth.uid()) and m.role = 'manager'
  )
);

drop policy if exists khalija_availability_manager_manage on public.khalija_availability;
create policy khalija_availability_manager_manage
on public.khalija_availability for all
to authenticated
using (
  exists (
    select 1 from public.khalija_businesses b
    where b.id = business_id and b.owner_user_id = (select auth.uid())
  )
  or exists (
    select 1 from public.khalija_business_members m
    where m.business_id = khalija_availability.business_id and m.user_id = (select auth.uid()) and m.role = 'manager'
  )
)
with check (
  exists (
    select 1 from public.khalija_businesses b
    where b.id = business_id and b.owner_user_id = (select auth.uid())
  )
  or exists (
    select 1 from public.khalija_business_members m
    where m.business_id = khalija_availability.business_id and m.user_id = (select auth.uid()) and m.role = 'manager'
  )
);

-- دسته‌های اولیه؛ اجرای دوباره فایل باعث تکرار داده نمی‌شود.
insert into public.khalija_categories (name_fa, slug, icon, sort_order) values
('زیبایی و آرایشگاه','beauty','✂️',10),
('ورزش و باشگاه','fitness','🏋️',20),
('عکاسی و تولید محتوا','photography','📷',30),
('اقامت و گردشگری','travel','🏨',40),
('تالار و رویداد','events','🎉',50),
('آموزش و کلاس خصوصی','education','🎓',60),
('خدمات خودرو','auto-services','🚗',70),
('دندان‌پزشکی و کلینیک','health-clinics','🦷',80),
('سایر خدمات','other','✨',90)
on conflict (slug) do nothing;
