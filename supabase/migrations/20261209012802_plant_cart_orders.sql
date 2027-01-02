-- Version 2 carts are separate from immutable historical single-plant orders.
create table public.plant_cart_orders (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  line_items jsonb not null check (jsonb_typeof(line_items)='array' and jsonb_array_length(line_items) between 1 and 99),
  cart_hash text not null check (cart_hash ~ '^[0-9a-f]{64}$'),
  fulfilment text not null check (fulfilment in ('pickup','post')),
  pickup_studio text,
  shipping_cents integer not null,
  shipping_gst_cents integer generated always as (round(shipping_cents::numeric/10)::integer) stored,
  subtotal_cents integer not null check (subtotal_cents > 0),
  tax_cents integer not null check (tax_cents > 0),
  total_cents integer generated always as (subtotal_cents+tax_cents) stored,
  tax_mode text not null default 'au_gst_exclusive' check (tax_mode='au_gst_exclusive'),
  stripe_tax_rate_id text not null check (stripe_tax_rate_id ~ '^txr_[A-Za-z0-9]+$'),
  currency text not null default 'aud' check (currency='aud'),
  status text not null default 'pending' check (status in ('pending','paid','expired','failed')),
  stripe_livemode boolean not null default false,
  stripe_session_id text unique,
  stripe_payment_intent text,
  customer_name text, customer_email text, customer_phone text, shipping_details jsonb,
  created_at timestamptz not null default now(), paid_at timestamptz,
  check ((fulfilment='pickup' and pickup_studio='hawthorn' and shipping_cents=0)
    or (fulfilment='post' and pickup_studio is null and shipping_cents=1268))
);
create index plant_cart_orders_paid_idx on public.plant_cart_orders(paid_at desc) where status='paid' and stripe_livemode;
create table public.plant_cart_checkout_events (
  event_id text primary key,
  order_id uuid not null references public.plant_cart_orders(id),
  received_at timestamptz not null default now()
);
alter table public.plant_cart_orders enable row level security;
alter table public.plant_cart_checkout_events enable row level security;
revoke all on public.plant_cart_orders, public.plant_cart_checkout_events from public,anon,authenticated;
grant all on public.plant_cart_orders, public.plant_cart_checkout_events to service_role;
grant select on public.plant_cart_orders to authenticated;
create policy plant_cart_orders_steward_read on public.plant_cart_orders for select to authenticated using ((select public.is_steward()));

-- An old Edge instance finishing during deployment must not create a second
-- order after version 2 has already claimed the same request ID.
create function public.plant_guard_legacy_request() returns trigger language plpgsql security invoker set search_path='' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.request_id::text,0));
  if exists(select 1 from public.plant_cart_orders where request_id=new.request_id) then
    raise exception 'request_id_conflict' using errcode='22023';
  end if;
  return new;
end $$;
create trigger plant_legacy_request_guard before insert on public.plant_online_orders for each row execute function public.plant_guard_legacy_request();
revoke all on function public.plant_guard_legacy_request() from public,anon,authenticated;
grant execute on function public.plant_guard_legacy_request() to service_role;

create function public.plant_begin_cart_order(
  p_request_id uuid,p_lines jsonb,p_fulfilment text,p_rate_key text,p_livemode boolean,p_tax_rate_id text
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare o public.plant_cart_orders; old_order public.plant_online_orders;
  line jsonb; lines jsonb := '[]'::jsonb; seen text[] := '{}'; item text; name text; size text; qty integer; unit_price integer;
  subtotal integer := 0; tax integer := 0; postage integer; n integer; fingerprint text; global_key text; client_limit_key text;
  bucket_start timestamptz := date_trunc('hour',now()) + floor(extract(minute from now())/10)*interval '10 minutes';
begin
  if p_request_id is null or p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) not between 1 and 99
      or p_fulfilment is null or p_fulfilment not in ('pickup','post') or p_livemode is null
      or p_rate_key is null or p_rate_key !~ '^[0-9a-f]{64}$' or p_tax_rate_id is null or p_tax_rate_id !~ '^txr_[A-Za-z0-9]+$' then
    raise exception 'invalid_order' using errcode='22023';
  end if;
  for line in select value from jsonb_array_elements(p_lines) order by value->>'item_id' loop
    item := line->>'item_id'; name := line->>'scientific_name'; size := line->>'plant_size';
    if jsonb_typeof(line) <> 'object' or item is null or item !~ '^pop-[0-9a-f]{24}$' or item=any(seen)
        or name is null or length(name) not between 1 and 120 or length(btrim(name))=0
        or size is null or size not in ('tubestock','14cm') or (size='14cm' and p_fulfilment='post')
        or jsonb_typeof(line->'quantity') is distinct from 'number' or (line->>'quantity') !~ '^[0-9]{1,3}$' then
      raise exception 'invalid_order' using errcode='22023';
    end if;
    qty := (line->>'quantity')::integer;
    if qty not between 1 and 100 then raise exception 'invalid_order' using errcode='22023'; end if;
    seen := array_append(seen,item);
    unit_price := case size when 'tubestock' then 400 else 2000 end;
    lines := lines || jsonb_build_array(jsonb_build_object('item_id',item,'scientific_name',name,'plant_size',size,'quantity',qty,
      'unit_price_cents',unit_price,'unit_gst_cents',unit_price/10,'subtotal_cents',unit_price*qty,
      'tax_cents',(unit_price/10)*qty,'total_cents',(unit_price+unit_price/10)*qty));
    subtotal := subtotal+unit_price*qty; tax := tax+(unit_price/10)*qty;
  end loop;
  -- The same lock namespace as the original request RPC serializes old retries.
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
  select * into old_order from public.plant_online_orders where request_id=p_request_id for update;
  if found then
    line := lines->0;
    if jsonb_array_length(lines)<>1 or old_order.item_id<>(line->>'item_id') or old_order.scientific_name<>(line->>'scientific_name')
        or old_order.plant_size<>(line->>'plant_size') or old_order.quantity<>(line->>'quantity')::integer
        or old_order.fulfilment<>p_fulfilment or old_order.stripe_livemode<>p_livemode or old_order.stripe_tax_rate_id<>p_tax_rate_id then
      raise exception 'request_id_conflict' using errcode='22023';
    end if;
    return jsonb_build_object('version',1,'order',to_jsonb(old_order));
  end if;
  select * into o from public.plant_cart_orders where request_id=p_request_id for update;
  if found then
    if o.line_items<>lines or o.fulfilment<>p_fulfilment or o.stripe_livemode<>p_livemode or o.stripe_tax_rate_id<>p_tax_rate_id then
      raise exception 'request_id_conflict' using errcode='22023';
    end if;
    return jsonb_build_object('version',2,'order',to_jsonb(o));
  end if;
  -- Live carts share historical limits; sandbox traffic has its own quotas.
  global_key := case when p_livemode then 'global' else 'test:global' end;
  client_limit_key := case when p_livemode then p_rate_key else 'test:'||p_rate_key end;
  insert into public.plant_checkout_limits values(global_key,bucket_start,1)
    on conflict(client_key,bucket) do update set attempts=public.plant_checkout_limits.attempts+1 returning attempts into n;
  if n>100 then raise exception 'rate_limited' using errcode='P0001'; end if;
  insert into public.plant_checkout_limits values(client_limit_key,bucket_start,1)
    on conflict(client_key,bucket) do update set attempts=public.plant_checkout_limits.attempts+1 returning attempts into n;
  if n>12 then raise exception 'rate_limited' using errcode='P0001'; end if;
  delete from public.plant_checkout_limits where bucket < now()-interval '1 day';
  postage := case p_fulfilment when 'post' then 1268 else 0 end;
  fingerprint := encode(sha256(convert_to(jsonb_build_object('version',2,'lines',lines,'fulfilment',p_fulfilment,'livemode',p_livemode,'tax_rate',p_tax_rate_id)::text,'UTF8')),'hex');
  insert into public.plant_cart_orders(request_id,line_items,cart_hash,fulfilment,pickup_studio,shipping_cents,subtotal_cents,tax_cents,stripe_livemode,stripe_tax_rate_id)
    values(p_request_id,lines,fingerprint,p_fulfilment,case when p_fulfilment='pickup' then 'hawthorn' end,postage,
      subtotal+postage,tax+round(postage::numeric/10)::integer,p_livemode,p_tax_rate_id) returning * into o;
  return jsonb_build_object('version',2,'order',to_jsonb(o));
end $$;

create function public.plant_attach_cart_session(p_order_id uuid,p_session_id text)
returns void language plpgsql security invoker set search_path='' as $$
declare o public.plant_cart_orders;
begin
  if p_session_id is null or p_session_id !~ '^cs_' then raise exception 'invalid_session'; end if;
  select * into strict o from public.plant_cart_orders where id=p_order_id for update;
  if o.stripe_session_id is not null and o.stripe_session_id<>p_session_id then raise exception 'session_conflict'; end if;
  update public.plant_cart_orders set stripe_session_id=p_session_id where id=p_order_id;
end $$;

create function public.plant_apply_cart_checkout_event(
  p_event_id text,p_order_id uuid,p_session_id text,p_payment_intent text,p_outcome text,
  p_total_cents integer,p_subtotal_cents integer,p_tax_cents integer,p_currency text,p_livemode boolean,p_cart_hash text,
  p_customer_name text,p_customer_email text,p_customer_phone text,p_shipping_details jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare o public.plant_cart_orders; inserted_id text;
begin
  if p_event_id is null or p_event_id !~ '^evt_' or p_session_id is null or p_session_id !~ '^cs_'
      or p_outcome is null or p_outcome not in ('pending','paid','expired','failed') then raise exception 'invalid_event'; end if;
  select * into strict o from public.plant_cart_orders where id=p_order_id for update;
  if p_currency is distinct from 'aud' or p_total_cents is distinct from o.total_cents or p_subtotal_cents is distinct from o.subtotal_cents
      or p_tax_cents is distinct from o.tax_cents or p_livemode is distinct from o.stripe_livemode or p_cart_hash is distinct from o.cart_hash
      or (o.stripe_session_id is not null and o.stripe_session_id<>p_session_id)
      or (p_outcome='paid' and o.fulfilment='post' and (p_shipping_details->'address'->>'country') is distinct from 'AU') then
    raise exception 'payment_mismatch';
  end if;
  insert into public.plant_cart_checkout_events(event_id,order_id) values(p_event_id,p_order_id)
    on conflict do nothing returning event_id into inserted_id;
  if inserted_id is null then return jsonb_build_object('duplicate',true,'status',o.status); end if;
  if o.status<>'paid' then
    update public.plant_cart_orders set stripe_session_id=p_session_id,
      status=case when p_outcome='pending' then status else p_outcome end,
      stripe_payment_intent=coalesce(p_payment_intent,stripe_payment_intent),
      customer_name=case when p_outcome='paid' then left(p_customer_name,200) else customer_name end,
      customer_email=case when p_outcome='paid' then left(p_customer_email,254) else customer_email end,
      customer_phone=case when p_outcome='paid' then left(p_customer_phone,80) else customer_phone end,
      shipping_details=case when p_outcome='paid' then p_shipping_details else shipping_details end,
      paid_at=case when p_outcome='paid' then now() else paid_at end
    where id=p_order_id returning * into o;
  end if;
  return jsonb_build_object('duplicate',false,'status',o.status);
end $$;
revoke all on function public.plant_begin_cart_order(uuid,jsonb,text,text,boolean,text) from public,anon,authenticated;
revoke all on function public.plant_attach_cart_session(uuid,text) from public,anon,authenticated;
revoke all on function public.plant_apply_cart_checkout_event(text,uuid,text,text,text,integer,integer,integer,text,boolean,text,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.plant_begin_cart_order(uuid,jsonb,text,text,boolean,text) to service_role;
grant execute on function public.plant_attach_cart_session(uuid,text) to service_role;
grant execute on function public.plant_apply_cart_checkout_event(text,uuid,text,text,text,integer,integer,integer,text,boolean,text,text,text,text,jsonb) to service_role;
