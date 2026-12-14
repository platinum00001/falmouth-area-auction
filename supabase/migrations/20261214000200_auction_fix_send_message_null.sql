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
    if b is null or not coalesce(b = l.buyer_id or b = l.high_bidder_id
        or exists (select 1 from public.auction_messages x where x.listing_id = p_listing and x.buyer_id = b), false) then
      raise exception 'You can only message people who contacted you, bid, or bought';
    end if;
  else b := auth.uid(); end if;
  insert into public.auction_messages (listing_id, buyer_id, sender_id, body) values (p_listing, b, auth.uid(), btrim(p_body)) returning * into m;
  return m;
end $$;
