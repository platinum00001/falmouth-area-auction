-- Falmouth Area Auction: schema, RLS, bidding rules, reports, admin, storage.
-- Everything is namespaced auction_* (tables/functions), schema auction_private (not exposed), bucket auction-photos.
-- No triggers on auth.users; the project is shared with other sites.

create schema if not exists auction_private;

create or replace function public.auction_bid_increment(cur numeric)
returns numeric language sql immutable set search_path = '' as $$
  select case when cur < 25 then 1 when cur < 100 then 2 when cur < 500 then 5 else 10 end::numeric
$$;

-- ---------- admins (by verified sign-in email, so the owner can be added before they sign up) ----------
create table public.auction_admins (
  email text primary key check (email = lower(email)),
  note text,
  created_at timestamptz not null default now()
);
alter table public.auction_admins enable row level security;
-- no policies: only server functions (and the dashboard / service role) read or change this table.

create or replace function auction_private.is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.auction_admins a where a.email = lower(coalesce(auth.jwt() ->> 'email', '')))
$$;
create or replace function public.auction_is_admin()
returns boolean language sql stable security invoker set search_path = '' as $$
  select auction_private.is_admin()
$$;

-- ---------- profiles ----------
create table public.auction_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Neighbor' check (char_length(display_name) between 1 and 60),
  town text,
  bio text check (char_length(bio) <= 500),
  created_at timestamptz not null default now()
);
create or replace function public.auction_ensure_profile(p_name text default null)
returns public.auction_profiles language plpgsql security invoker set search_path = '' as $$
declare r public.auction_profiles;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  insert into public.auction_profiles (id, display_name)
  values (auth.uid(), left(coalesce(nullif(btrim(p_name), ''), nullif(split_part(coalesce(auth.jwt() ->> 'email', ''), '@', 1), ''), 'Neighbor'), 60))
  on conflict (id) do nothing;
  select * into r from public.auction_profiles where id = auth.uid();
  return r;
end $$;

-- ---------- listings ----------
create table public.auction_listings (
  id uuid primary key default gen_random_uuid(),
  seller_id uuid not null default auth.uid() references public.auction_profiles(id) on delete cascade,
  title text not null check (char_length(title) between 3 and 120),
  description text check (char_length(description) <= 4000),
  category text not null check (category in ('furniture','home','outdoor','tools','electronics','clothing','kids','sports','collectibles','books','vehicles','other')),
  condition text not null check (condition in ('new','like_new','good','fair','for_parts')),
  type text not null check (type in ('auction','fixed')),
  status text not null default 'active' check (status in ('active','sold','ended','cancelled','removed')),
  price numeric(10,2) check (price >= 0),             -- fixed price, or optional Buy-it-now on an auction
  start_price numeric(10,2) check (start_price >= 1), -- optional in the form; defaults to 1
  reserve numeric(10,2) check (reserve >= 0),         -- hidden minimum; optional
  current_bid numeric(10,2),
  bid_count int not null default 0,
  high_bidder_id uuid references public.auction_profiles(id),
  buyer_id uuid references public.auction_profiles(id),
  sold_at timestamptz,
  ends_at timestamptz,
  pickup_area text not null check (char_length(pickup_area) between 2 and 80),
  photos text[] not null default '{}' check (cardinality(photos) <= 6),
  removed_reason text,
  removed_at timestamptz,
  created_at timestamptz not null default now(),
  constraint auction_fields check (type <> 'auction' or (start_price is not null and ends_at is not null)),
  constraint fixed_fields check (type <> 'fixed' or price is not null)
);
create index auction_listings_active_idx on public.auction_listings (status, category, ends_at);
create index auction_listings_seller_idx on public.auction_listings (seller_id);
create index auction_listings_high_bidder_idx on public.auction_listings (high_bidder_id);
create index auction_listings_buyer_idx on public.auction_listings (buyer_id);

-- Prohibited items: hard-block the clearest terms server-side (the form also shows the full policy).
create or replace function auction_private.prohibited_check(t text)
returns text language plpgsql immutable set search_path = '' as $$
declare s text := lower(coalesce(t, '')); w text;
begin
  foreach w in array array['firearm','firearms','handgun','pistol','revolver','rifle','shotgun','ammo','ammunition','silencer','suppressor',
    'peptide','peptides','bpc-157','bpc157','semaglutide','tirzepatide','retatrutide','ozempic',
    'marijuana','cannabis','cocaine','heroin','fentanyl','oxycodone','adderall','steroids','vape juice','e-liquid'] loop
    if s ~ ('(^|[^a-z0-9])' || replace(w, '-', '\-') || '([^a-z0-9]|$)') then return w; end if;
  end loop;
  return null;
end $$;

create or replace function auction_private.listings_guard()
returns trigger language plpgsql set search_path = '' as $$
declare bad text;
begin
  if tg_op = 'INSERT' then
    new.current_bid := null; new.bid_count := 0; new.high_bidder_id := null;
    new.buyer_id := null; new.sold_at := null; new.created_at := now();
    new.removed_reason := null; new.removed_at := null; new.status := 'active';
    if new.type = 'auction' and new.start_price is null then new.start_price := 1; end if;
    if new.type = 'auction' then
      if new.ends_at <= now() then raise exception 'The auction end time must be in the future'; end if;
      if new.ends_at > now() + interval '14 days' then raise exception 'Auctions can run at most 14 days'; end if;
      if new.reserve is not null and new.reserve < new.start_price then raise exception 'Reserve must be at least the starting price'; end if;
    else new.ends_at := null; new.start_price := null; new.reserve := null; end if;
  end if;
  if tg_op = 'INSERT' or current_user in ('anon', 'authenticated') then
    bad := auction_private.prohibited_check(new.title || ' ' || coalesce(new.description, ''));
    if bad is not null then raise exception 'Prohibited item: "%" can not be listed here (see the prohibited items list)', bad; end if;
  end if;
  if tg_op = 'UPDATE' and current_user in ('anon', 'authenticated') then   -- client edits; server functions run as owner and skip this
    new.current_bid := old.current_bid; new.bid_count := old.bid_count; new.high_bidder_id := old.high_bidder_id;
    new.buyer_id := old.buyer_id; new.sold_at := old.sold_at; new.seller_id := old.seller_id; new.type := old.type;
    new.removed_reason := old.removed_reason; new.removed_at := old.removed_at; new.created_at := old.created_at;
    if new.status <> old.status and not (old.status = 'active' and new.status = 'cancelled' and old.bid_count = 0) then new.status := old.status; end if;
    if old.bid_count > 0 or old.status <> 'active' then
      new.ends_at := old.ends_at; new.start_price := old.start_price; new.reserve := old.reserve; new.price := old.price;
    end if;
  end if;
  return new;
end $$;
create trigger auction_listings_guard before insert or update on public.auction_listings
  for each row execute function auction_private.listings_guard();

-- ---------- bids ----------
create table public.auction_bids (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.auction_listings(id) on delete cascade,
  bidder_id uuid not null default auth.uid() references public.auction_profiles(id) on delete cascade,
  amount numeric(10,2) not null check (amount > 0),
  created_at timestamptz not null default now()
);
create index auction_bids_listing_idx on public.auction_bids (listing_id, amount desc);
create index auction_bids_bidder_idx on public.auction_bids (bidder_id);

create or replace function auction_private.bids_before_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare l public.auction_listings%rowtype; min_next numeric;
begin
  if auth.uid() is null or new.bidder_id is distinct from auth.uid() then raise exception 'Sign in to bid'; end if;
  select * into l from public.auction_listings where id = new.listing_id for update;
  if not found then raise exception 'Listing not found'; end if;
  if l.type <> 'auction' then raise exception 'This listing is not an auction'; end if;
  if l.status <> 'active' then raise exception 'This auction is closed'; end if;
  if now() >= l.ends_at then raise exception 'This auction has ended'; end if;
  if new.bidder_id = l.seller_id then raise exception 'You cannot bid on your own listing'; end if;
  min_next := case when l.current_bid is null then l.start_price else l.current_bid + public.auction_bid_increment(l.current_bid) end;
  if new.amount < min_next then raise exception 'Bid must be at least %', min_next; end if;
  new.created_at := now();
  update public.auction_listings
     set current_bid = new.amount, bid_count = bid_count + 1, high_bidder_id = new.bidder_id,
         ends_at = greatest(l.ends_at, now() + interval '2 minutes')   -- soft close
   where id = l.id;
  return new;
end $$;
create trigger auction_bids_before_insert before insert on public.auction_bids
  for each row execute function auction_private.bids_before_insert();

create or replace function public.auction_place_bid(p_listing uuid, p_amount numeric)
returns public.auction_listings language plpgsql security invoker set search_path = '' as $$
declare r public.auction_listings;
begin
  insert into public.auction_bids (listing_id, bidder_id, amount) values (p_listing, auth.uid(), p_amount);
  select * into r from public.auction_listings where id = p_listing;
  return r;
end $$;

-- Buy it now: reserves the item for the caller. Payment and pickup are arranged by buyer and seller directly.
create or replace function auction_private.buy_now(p_listing uuid)
returns public.auction_listings language plpgsql security definer set search_path = '' as $$
declare l public.auction_listings%rowtype; r public.auction_listings;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select * into l from public.auction_listings where id = p_listing for update;
  if not found or l.status <> 'active' then raise exception 'No longer available'; end if;
  if l.seller_id = auth.uid() then raise exception 'That is your listing'; end if;
  if l.price is null then raise exception 'No Buy it now price'; end if;
  if l.type = 'auction' and (now() >= l.ends_at or coalesce(l.current_bid, 0) >= l.price) then
    raise exception 'Buy it now is no longer available';
  end if;
  update public.auction_listings set status = 'sold', buyer_id = auth.uid(), sold_at = now() where id = p_listing returning * into r;
  return r;
end $$;
create or replace function public.auction_buy_now(p_listing uuid)
returns public.auction_listings language sql security invoker set search_path = '' as $$
  select * from auction_private.buy_now(p_listing)
$$;

-- Close finished auctions (idempotent; the site calls it on every load). Sold to the high bidder if the reserve is met.
create or replace function auction_private.close_ended()
returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  update public.auction_listings
     set status = case when bid_count > 0 and current_bid >= coalesce(reserve, 0) then 'sold' else 'ended' end,
         buyer_id = case when bid_count > 0 and current_bid >= coalesce(reserve, 0) then high_bidder_id else null end,
         sold_at = case when bid_count > 0 and current_bid >= coalesce(reserve, 0) then ends_at else null end
   where type = 'auction' and status = 'active' and ends_at <= now();
  get diagnostics n = row_count;
  return n;
end $$;
create or replace function public.auction_close_ended()
returns int language sql volatile security invoker set search_path = '' as $$
  select auction_private.close_ended()
$$;

-- ---------- messages (contact the seller) ----------
-- One thread per (listing, buyer). The buyer starts it; the seller can reply, or start one with the high bidder / buyer.
create table public.auction_messages (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.auction_listings(id) on delete cascade,
  buyer_id uuid not null references public.auction_profiles(id) on delete cascade,
  sender_id uuid not null references public.auction_profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 1500),
  created_at timestamptz not null default now()
);
create index auction_messages_listing_idx on public.auction_messages (listing_id, buyer_id, created_at);
create index auction_messages_buyer_idx on public.auction_messages (buyer_id);
create index auction_messages_sender_idx on public.auction_messages (sender_id);

create or replace function auction_private.send_message(p_listing uuid, p_buyer uuid, p_body text)
returns public.auction_messages language plpgsql security definer set search_path = '' as $$
declare l public.auction_listings%rowtype; b uuid; m public.auction_messages;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select * into l from public.auction_listings where id = p_listing;
  if not found or l.status = 'removed' then raise exception 'Listing not found'; end if;
  if btrim(coalesce(p_body, '')) = '' then raise exception 'Write a message first'; end if;
  if auth.uid() = l.seller_id then
    b := p_buyer;
    if b is null or not (b = l.buyer_id or b = l.high_bidder_id
        or exists (select 1 from public.auction_messages x where x.listing_id = p_listing and x.buyer_id = b)) then
      raise exception 'You can only message people who contacted you, bid, or bought';
    end if;
  else b := auth.uid(); end if;
  insert into public.auction_messages (listing_id, buyer_id, sender_id, body) values (p_listing, b, auth.uid(), btrim(p_body)) returning * into m;
  return m;
end $$;
create or replace function public.auction_send_message(p_listing uuid, p_buyer uuid, p_body text)
returns public.auction_messages language sql security invoker set search_path = '' as $$
  select * from auction_private.send_message(p_listing, p_buyer, p_body)
$$;

-- ---------- reports + admin removal ----------
create table public.auction_reports (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.auction_listings(id) on delete cascade,
  reporter_id uuid not null default auth.uid() references public.auction_profiles(id) on delete cascade,
  reason text not null check (reason in ('prohibited','scam','misleading','duplicate','offensive','other')),
  details text check (char_length(details) <= 1000),
  status text not null default 'open' check (status in ('open','dismissed','actioned')),
  created_at timestamptz not null default now(),
  unique (listing_id, reporter_id)
);
create index auction_reports_reporter_idx on public.auction_reports (reporter_id);
create index auction_reports_status_idx on public.auction_reports (status, created_at);

create or replace function auction_private.admin_remove(p_listing uuid, p_reason text)
returns public.auction_listings language plpgsql security definer set search_path = '' as $$
declare r public.auction_listings;
begin
  if not auction_private.is_admin() then raise exception 'Admins only'; end if;
  update public.auction_listings set status = 'removed', removed_reason = nullif(btrim(p_reason), ''), removed_at = now()
   where id = p_listing returning * into r;
  if not found then raise exception 'Listing not found'; end if;
  update public.auction_reports set status = 'actioned' where listing_id = p_listing and status = 'open';
  return r;
end $$;
create or replace function public.auction_admin_remove(p_listing uuid, p_reason text)
returns public.auction_listings language sql security invoker set search_path = '' as $$
  select * from auction_private.admin_remove(p_listing, p_reason)
$$;

create or replace function auction_private.admin_restore(p_listing uuid)
returns public.auction_listings language plpgsql security definer set search_path = '' as $$
declare r public.auction_listings;
begin
  if not auction_private.is_admin() then raise exception 'Admins only'; end if;
  update public.auction_listings
     set status = case when type = 'auction' and ends_at <= now() then 'ended' else 'active' end, removed_reason = null, removed_at = null
   where id = p_listing and status = 'removed' returning * into r;
  if not found then raise exception 'Listing is not removed'; end if;
  return r;
end $$;
create or replace function public.auction_admin_restore(p_listing uuid)
returns public.auction_listings language sql security invoker set search_path = '' as $$
  select * from auction_private.admin_restore(p_listing)
$$;

create or replace function auction_private.admin_resolve_report(p_report uuid, p_status text)
returns public.auction_reports language plpgsql security definer set search_path = '' as $$
declare r public.auction_reports;
begin
  if not auction_private.is_admin() then raise exception 'Admins only'; end if;
  if p_status not in ('open','dismissed','actioned') then raise exception 'Bad status'; end if;
  update public.auction_reports set status = p_status where id = p_report returning * into r;
  return r;
end $$;
create or replace function public.auction_admin_resolve_report(p_report uuid, p_status text)
returns public.auction_reports language sql security invoker set search_path = '' as $$
  select * from auction_private.admin_resolve_report(p_report, p_status)
$$;

-- ---------- RLS ----------
alter table public.auction_profiles enable row level security;
alter table public.auction_listings enable row level security;
alter table public.auction_bids enable row level security;
alter table public.auction_messages enable row level security;
alter table public.auction_reports enable row level security;

create policy "profiles readable" on public.auction_profiles for select to anon, authenticated using (true);
create policy "create own profile" on public.auction_profiles for insert to authenticated with check ((select auth.uid()) = id);
create policy "update own profile" on public.auction_profiles for update to authenticated
  using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

create policy "listings readable" on public.auction_listings for select to anon, authenticated
  using (status <> 'removed' or seller_id = (select auth.uid()) or (select auction_private.is_admin()));
create policy "create own listing" on public.auction_listings for insert to authenticated with check (seller_id = (select auth.uid()));
create policy "edit own listing" on public.auction_listings for update to authenticated
  using (seller_id = (select auth.uid()) and status <> 'removed') with check (seller_id = (select auth.uid()));
create policy "delete own unbid listing" on public.auction_listings for delete to authenticated
  using (seller_id = (select auth.uid()) and bid_count = 0 and status <> 'removed');

create policy "bids readable" on public.auction_bids for select to anon, authenticated using (true);
create policy "place own bid" on public.auction_bids for insert to authenticated with check (bidder_id = (select auth.uid()));

create policy "thread members read messages" on public.auction_messages for select to authenticated
  using (buyer_id = (select auth.uid())
         or exists (select 1 from public.auction_listings l where l.id = listing_id and l.seller_id = (select auth.uid())));

create policy "report a listing" on public.auction_reports for insert to authenticated with check (reporter_id = (select auth.uid()));
create policy "read own or admin reports" on public.auction_reports for select to authenticated
  using (reporter_id = (select auth.uid()) or (select auction_private.is_admin()));

-- ---------- grants ----------
revoke all on public.auction_admins, public.auction_profiles, public.auction_listings, public.auction_bids,
  public.auction_messages, public.auction_reports from anon, authenticated;
grant select on public.auction_profiles, public.auction_listings, public.auction_bids to anon, authenticated;
grant insert (id, display_name) on public.auction_profiles to authenticated;
grant update (display_name, town, bio) on public.auction_profiles to authenticated;
grant insert (title, description, category, condition, type, price, start_price, reserve, ends_at, pickup_area, photos) on public.auction_listings to authenticated;
grant update (title, description, category, condition, pickup_area, photos, status, price, start_price, reserve, ends_at) on public.auction_listings to authenticated;
grant delete on public.auction_listings to authenticated;
grant insert (listing_id, bidder_id, amount) on public.auction_bids to authenticated;
grant select on public.auction_messages to authenticated;
grant select on public.auction_reports to authenticated;
grant insert (listing_id, reason, details) on public.auction_reports to authenticated;
grant usage on schema public to anon, authenticated;

revoke execute on all functions in schema auction_private from public, anon, authenticated;
grant usage on schema auction_private to anon, authenticated;
grant execute on function auction_private.is_admin() to anon, authenticated;
grant execute on function auction_private.buy_now(uuid), auction_private.send_message(uuid, uuid, text),
  auction_private.admin_remove(uuid, text), auction_private.admin_restore(uuid), auction_private.admin_resolve_report(uuid, text) to authenticated;
grant execute on function auction_private.close_ended() to anon, authenticated;
revoke execute on function public.auction_place_bid(uuid, numeric), public.auction_buy_now(uuid), public.auction_ensure_profile(text),
  public.auction_send_message(uuid, uuid, text), public.auction_admin_remove(uuid, text), public.auction_admin_restore(uuid),
  public.auction_admin_resolve_report(uuid, text), public.auction_is_admin(), public.auction_close_ended(), public.auction_bid_increment(numeric) from public, anon;
grant execute on function public.auction_place_bid(uuid, numeric), public.auction_buy_now(uuid), public.auction_ensure_profile(text),
  public.auction_send_message(uuid, uuid, text), public.auction_admin_remove(uuid, text), public.auction_admin_restore(uuid),
  public.auction_admin_resolve_report(uuid, text), public.auction_is_admin(), public.auction_bid_increment(numeric) to authenticated;
grant execute on function public.auction_close_ended(), public.auction_is_admin(), public.auction_bid_increment(numeric) to anon;
grant execute on function public.auction_close_ended() to authenticated;

-- ---------- storage: listing photos ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('auction-photos', 'auction-photos', true, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;
create policy "auction: upload own photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'auction-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "auction: read photos" on storage.objects for select to anon, authenticated using (bucket_id = 'auction-photos');
create policy "auction: delete own photos" on storage.objects for delete to authenticated
  using (bucket_id = 'auction-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
