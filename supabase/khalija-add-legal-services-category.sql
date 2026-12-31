-- Add the legal-services category to Khalija.
-- Additive and idempotent: does not modify RLS, existing businesses, or registration permissions.
insert into public.khalija_categories (name_fa, slug, icon, sort_order, is_active)
values ('خدمات حقوقی و وکیل', 'legal-services', '⚖️', 100, true)
on conflict (slug) do nothing;
