-- Migration 0047: Add channel pricing, short code, and image url to menu items
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS image_url text;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS short_code text;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS parcel_price bigint;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS parcel_available boolean DEFAULT true;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS zomato_price bigint;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS zomato_available boolean DEFAULT true;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS swiggy_price bigint;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS swiggy_available boolean DEFAULT true;
