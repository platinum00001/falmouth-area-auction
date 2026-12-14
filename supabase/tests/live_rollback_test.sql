do $t$
declare
  rep text[] := '{}'; ad uuid := gen_random_uuid(); s uuid := gen_random_uuid(); b1 uuid := gen_random_uuid(); b2 uuid := gen_random_uuid();
  la uuid; lf uuid; lq uuid; lbad uuid; r public.auction_listings; n int; rid uuid; m public.auction_messages;
begin
  insert into auth.users (id, instance_id, aud, role, email) values
    (ad,'00000000-0000-0000-0000-000000000000','authenticated','authenticated','at-admin@example.invalid'),
    (s,'00000000-0000-0000-0000-000000000000','authenticated','authenticated','at-seller@example.invalid'),
    (b1,'00000000-0000-0000-0000-000000000000','authenticated','authenticated','at-b1@example.invalid'),
    (b2,'00000000-0000-0000-0000-000000000000','authenticated','authenticated','at-b2@example.invalid');
  insert into public.auction_admins(email) values ('at-admin@example.invalid');
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', ad, 'role','authenticated','email','at-admin@example.invalid')::text, true); perform public.auction_ensure_profile('Admin');
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role','authenticated','email','at-seller@example.invalid')::text, true); perform public.auction_ensure_profile('Seller');
  perform set_config('request.jwt.claims', json_build_object('sub', b1, 'role','authenticated','email','at-b1@example.invalid')::text, true); perform public.auction_ensure_profile('B1');
  perform set_config('request.jwt.claims', json_build_object('sub', b2, 'role','authenticated','email','at-b2@example.invalid')::text, true); perform public.auction_ensure_profile('B2');
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role','authenticated','email','at-seller@example.invalid')::text, true);
  insert into public.auction_listings (title,category,condition,type,start_price,reserve,ends_at,pickup_area,price)
    values ('AT test auction','furniture','good','auction',40,60,now()+interval '1 hour','Falmouth',100) returning id into la;
  insert into public.auction_listings (title,category,condition,type,ends_at,pickup_area)
    values ('AT soft close, no start price','tools','good','auction',now()+interval '60 seconds','Falmouth') returning id into lq;
  insert into public.auction_listings (title,category,condition,type,price,pickup_area) values ('AT fixed','home','good','fixed',25,'Falmouth') returning id into lf;
  begin update public.auction_listings set current_bid=999 where id=la; rep := rep || 'FAIL forged current_bid allowed'::text; exception when others then rep := rep || 'PASS forged current_bid rejected (no column grant)'::text; end;
  select start_price into r.start_price from public.auction_listings where id=lq; rep := rep || ('PASS default start price='||r.start_price);
  begin insert into public.auction_listings (title,category,condition,type,price,pickup_area) values ('AT Peptide vial BPC-157','other','new','fixed',20,'Falmouth'); rep := rep || 'FAIL prohibited allowed'::text;
  exception when others then rep := rep || ('PASS prohibited rejected: '||sqlerrm); end;
  insert into public.auction_listings (title,category,condition,type,price,pickup_area) values ('AT Wine rack','home','good','fixed',20,'Falmouth') returning id into lbad;
  rep := rep || 'PASS benign wine rack allowed'::text;
  begin perform public.auction_place_bid(la, 50); rep := rep || 'FAIL self-bid'::text; exception when others then rep := rep || ('PASS self-bid rejected: '||sqlerrm); end;
  perform set_config('request.jwt.claims', json_build_object('sub', b1, 'role','authenticated')::text, true);
  begin perform public.auction_place_bid(la, 39); rep := rep || 'FAIL low bid'::text; exception when others then rep := rep || ('PASS low bid rejected: '||sqlerrm); end;
  r := public.auction_place_bid(la, 40); rep := rep || ('PASS bid 40 ok count='||r.bid_count);
  perform set_config('request.jwt.claims', json_build_object('sub', b2, 'role','authenticated')::text, true);
  begin perform public.auction_place_bid(la, 41); rep := rep || 'FAIL increment'::text; exception when others then rep := rep || ('PASS increment enforced: '||sqlerrm); end;
  r := public.auction_place_bid(la, 42); rep := rep || ('PASS outbid, high bidder is b2: '||(r.high_bidder_id=b2)::text);
  r := public.auction_place_bid(lq, 1); rep := rep || ('PASS soft close ends_at in ~'||round(extract(epoch from (r.ends_at-now())))::text||'s (expect ~120)');
  update public.auction_listings set title='hacked' where id=la; select count(*) into n from public.auction_listings where id=la and title='AT test auction'; rep := rep || ('PASS non-owner cannot edit: '||(n=1)::text);
  -- buy now on auction (price 100, current 42)
  perform set_config('request.jwt.claims', json_build_object('sub', b1, 'role','authenticated')::text, true);
  r := public.auction_buy_now(lf); rep := rep || ('PASS buy-now fixed -> '||r.status);
  begin perform public.auction_buy_now(lf); rep := rep || 'FAIL double buy'::text; exception when others then rep := rep || 'PASS second buy rejected'::text; end;
  -- messages
  m := public.auction_send_message(lf, null, 'Hi, can I pick up Saturday?'); rep := rep || 'PASS buyer message sent'::text;
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role','authenticated')::text, true);
  begin perform public.auction_send_message(lf, b2, 'x'); rep := rep || 'FAIL seller msg stranger'::text; exception when others then rep := rep || 'PASS seller cannot cold-message stranger'::text; end;
  m := public.auction_send_message(lf, b1, 'Saturday works'); rep := rep || 'PASS seller reply sent'::text;
  select count(*) into n from public.auction_messages; rep := rep || ('PASS seller sees thread: '||n||' msgs');
  perform set_config('request.jwt.claims', json_build_object('sub', b2, 'role','authenticated')::text, true);
  select count(*) into n from public.auction_messages; rep := rep || ('PASS stranger sees 0 msgs: '||(n=0)::text);
  -- seller tamper after bids
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role','authenticated')::text, true);
  update public.auction_listings set ends_at=now()+interval '9 days', status='sold', reserve=1 where id=la;
  select count(*) into n from public.auction_listings where id=la and current_bid=42 and status='active' and reserve=60 and ends_at < now()+interval '2 hours'; rep := rep || ('PASS seller cannot tamper after bids: '||(n=1)::text);
  -- reports + admin
  perform set_config('request.jwt.claims', json_build_object('sub', b1, 'role','authenticated')::text, true);
  insert into public.auction_reports (listing_id, reason, details) values (lbad, 'prohibited', 'AT test') returning id into rid; rep := rep || 'PASS report filed'::text;
  begin insert into public.auction_reports (listing_id, reason) values (lbad, 'scam'); rep := rep || 'FAIL duplicate report'::text; exception when others then rep := rep || 'PASS duplicate report rejected'::text; end;
  begin perform public.auction_admin_remove(lbad, 'x'); rep := rep || 'FAIL non-admin removal'::text; exception when others then rep := rep || ('PASS non-admin removal rejected: '||sqlerrm); end;
  select count(*) into n from public.auction_reports; rep := rep || ('PASS reporter sees own report only: '||n);
  perform set_config('request.jwt.claims', json_build_object('sub', b2, 'role','authenticated')::text, true);
  select count(*) into n from public.auction_reports; rep := rep || ('PASS other user sees 0 reports: '||(n=0)::text);
  perform set_config('request.jwt.claims', json_build_object('sub', ad, 'role','authenticated','email','at-admin@example.invalid')::text, true);
  select count(*) into n from public.auction_reports; rep := rep || ('PASS admin sees reports: '||n);
  r := public.auction_admin_remove(lbad, 'Test removal'); rep := rep || ('PASS admin removed -> '||r.status);
  select status into r.status from public.auction_reports where id=rid; rep := rep || ('PASS report auto-actioned: '||r.status);
  perform set_config('request.jwt.claims', json_build_object('sub', b2, 'role','authenticated')::text, true);
  select count(*) into n from public.auction_listings where id=lbad; rep := rep || ('PASS removed listing hidden from public: '||(n=0)::text);
  begin perform public.auction_place_bid(lbad, 5); rep := rep || 'FAIL'::text; exception when others then rep := rep || 'PASS cannot act on removed listing'::text; end;
  perform set_config('request.jwt.claims', json_build_object('sub', ad, 'role','authenticated','email','at-admin@example.invalid')::text, true);
  r := public.auction_admin_restore(lbad); rep := rep || ('PASS admin restore -> '||r.status);
  -- close ended
  reset role;
  update public.auction_listings set ends_at = now() - interval '1 second' where id=la;
  set local role anon; perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  n := public.auction_close_ended(); rep := rep || ('PASS anon close_ended closed '||n);
  select status into r.status from public.auction_listings where id=la; rep := rep || ('PASS reserve 60 not met (bid 42) -> '||r.status);
  begin perform public.auction_place_bid(la, 100); rep := rep || 'FAIL anon bid'::text; exception when others then rep := rep || 'PASS anon bid rejected'::text; end;
  begin insert into public.auction_listings (title,category,condition,type,price,pickup_area,seller_id) values ('x1','other','good','fixed',1,'xx',s); rep := rep || 'FAIL anon insert'::text; exception when others then rep := rep || 'PASS anon insert rejected'::text; end;
  begin perform public.auction_admin_remove(lbad,'x'); rep := rep || 'FAIL anon admin'::text; exception when others then rep := rep || 'PASS anon admin rejected'::text; end;
  select count(*) into n from public.auction_listings; rep := rep || ('PASS anon reads listings: '||n);
  reset role;
  raise exception E'AT_REPORT\n%', array_to_string(rep, E'\n');
end $t$;