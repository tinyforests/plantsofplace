-- Paid preorders are separate from Counter stock and in-person sales.
-- Prerequisite: Counter's public.is_steward() function and Supabase roles.
create table public.plant_online_orders (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  item_id text not null,
  scientific_name text not null check (length(scientific_name) between 1 and 120),
  plant_size text not null check (plant_size in ('tubestock','14cm')),
  quantity integer not null check (quantity between 1 and 100),
  fulfilment text not null check (fulfilment in ('pickup','post')),
  pickup_studio text,
  unit_price_cents integer not null,
  shipping_cents integer not null,
  unit_gst_cents integer generated always as (round(unit_price_cents::numeric / 10)::integer) stored,
  shipping_gst_cents integer generated always as (round(shipping_cents::numeric / 10)::integer) stored,
  subtotal_cents integer generated always as (unit_price_cents * quantity + shipping_cents) stored,
  tax_cents integer generated always as (round(unit_price_cents::numeric / 10)::integer * quantity + round(shipping_cents::numeric / 10)::integer) stored,
  total_cents integer generated always as (unit_price_cents * quantity + shipping_cents + round(unit_price_cents::numeric / 10)::integer * quantity + round(shipping_cents::numeric / 10)::integer) stored,
  tax_mode text not null default 'au_gst_exclusive' check (tax_mode = 'au_gst_exclusive'),
  stripe_tax_rate_id text not null check (stripe_tax_rate_id ~ '^txr_[A-Za-z0-9]+$'),
  currency text not null default 'aud' check (currency = 'aud'),
  status text not null default 'pending' check (status in ('pending','paid','expired','failed')),
  stripe_livemode boolean not null default false,
  stripe_session_id text unique,
  stripe_payment_intent text,
  customer_name text,
  customer_email text,
  customer_phone text,
  shipping_details jsonb,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  check (unit_price_cents = case plant_size when 'tubestock' then 400 else 2000 end),
  check ((fulfilment = 'pickup' and pickup_studio = 'hawthorn' and shipping_cents = 0)
    or (fulfilment = 'post' and plant_size = 'tubestock' and pickup_studio is null and shipping_cents = 1695))
);
create index plant_online_orders_paid_idx on public.plant_online_orders(paid_at desc)
  where status = 'paid' and stripe_livemode;
create table public.plant_checkout_events (
  event_id text primary key,
  order_id uuid not null references public.plant_online_orders(id),
  received_at timestamptz not null default now()
);
create table public.plant_checkout_limits (
  client_key text not null,
  bucket timestamptz not null,
  attempts integer not null,
  primary key(client_key,bucket)
);
alter table public.plant_online_orders enable row level security;
alter table public.plant_checkout_events enable row level security;
alter table public.plant_checkout_limits enable row level security;
revoke all on public.plant_online_orders, public.plant_checkout_events, public.plant_checkout_limits from public, anon, authenticated;
grant all on public.plant_online_orders, public.plant_checkout_events, public.plant_checkout_limits to service_role;
grant select on public.plant_online_orders to authenticated;
create policy plant_orders_steward_read on public.plant_online_orders for select to authenticated
  using ((select public.is_steward()));

create function public.plant_begin_order(
  p_request_id uuid, p_item_id text, p_scientific_name text, p_plant_size text,
  p_quantity integer, p_fulfilment text, p_rate_key text, p_livemode boolean,p_tax_rate_id text
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare o public.plant_online_orders; n integer;
  b timestamptz := date_trunc('hour', now()) + floor(extract(minute from now()) / 10) * interval '10 minutes';
begin
  if p_request_id is null or p_item_id !~ '^pop-[0-9a-f]{24}$'
      or p_scientific_name is null or length(p_scientific_name) not between 1 and 120
      or p_plant_size not in ('tubestock','14cm') or p_quantity not between 1 and 100
      or p_fulfilment not in ('pickup','post') or (p_plant_size='14cm' and p_fulfilment='post')
      or p_rate_key !~ '^[0-9a-f]{64}$' or p_livemode is null
      or p_tax_rate_id is null or p_tax_rate_id !~ '^txr_[A-Za-z0-9]+$' then
    raise exception 'invalid_order' using errcode='22023';
  end if;
  -- Serialize retries with the same request ID, including concurrent first use.
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  select * into o from public.plant_online_orders where request_id=p_request_id for update;
  if found then
    if o.item_id <> p_item_id or o.scientific_name <> p_scientific_name or o.plant_size <> p_plant_size
        or o.quantity <> p_quantity or o.fulfilment <> p_fulfilment or o.stripe_livemode <> p_livemode
        or o.stripe_tax_rate_id <> p_tax_rate_id then
      raise exception 'request_id_conflict' using errcode='22023';
    end if;
    return to_jsonb(o);
  end if;
  -- Fixed-window limits persist across Edge instances. Store salted hashes only.
  insert into public.plant_checkout_limits values ('global',b,1)
    on conflict (client_key,bucket) do update set attempts=public.plant_checkout_limits.attempts+1
    returning attempts into n;
  if n > 100 then raise exception 'rate_limited' using errcode='P0001'; end if;
  insert into public.plant_checkout_limits values (p_rate_key,b,1)
    on conflict (client_key,bucket) do update set attempts=public.plant_checkout_limits.attempts+1
    returning attempts into n;
  if n > 12 then raise exception 'rate_limited' using errcode='P0001'; end if;
  delete from public.plant_checkout_limits where bucket < now() - interval '1 day';
  insert into public.plant_online_orders(request_id,item_id,scientific_name,plant_size,quantity,fulfilment,pickup_studio,unit_price_cents,shipping_cents,stripe_livemode,stripe_tax_rate_id)
    values(p_request_id,p_item_id,p_scientific_name,p_plant_size,p_quantity,p_fulfilment,
      case when p_fulfilment='pickup' then 'hawthorn' end,
      case p_plant_size when 'tubestock' then 400 else 2000 end,
      case p_fulfilment when 'post' then 1695 else 0 end,p_livemode,p_tax_rate_id)
    returning * into o;
  return to_jsonb(o);
end $$;

create function public.plant_attach_session(p_order_id uuid,p_session_id text)
returns void language plpgsql security invoker set search_path = '' as $$
declare o public.plant_online_orders;
begin
  if p_session_id is null or p_session_id !~ '^cs_' then raise exception 'invalid_session'; end if;
  select * into strict o from public.plant_online_orders where id=p_order_id for update;
  if o.stripe_session_id is not null and o.stripe_session_id<>p_session_id then raise exception 'session_conflict'; end if;
  update public.plant_online_orders set stripe_session_id=p_session_id where id=p_order_id;
end $$;

create function public.plant_apply_checkout_event(
  p_event_id text,p_order_id uuid,p_session_id text,p_payment_intent text,
  p_outcome text,p_total_cents integer,p_subtotal_cents integer,p_tax_cents integer,p_currency text,p_livemode boolean,
  p_customer_name text,p_customer_email text,p_customer_phone text,p_shipping_details jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare o public.plant_online_orders; inserted_id text;
begin
  if p_event_id is null or p_event_id !~ '^evt_' or p_session_id is null or p_session_id !~ '^cs_'
      or p_outcome is null or p_outcome not in ('pending','paid','expired','failed') then raise exception 'invalid_event'; end if;
  select * into strict o from public.plant_online_orders where id=p_order_id for update;
  if p_currency is distinct from 'aud' or p_total_cents is distinct from o.total_cents
      or p_subtotal_cents is distinct from o.subtotal_cents or p_tax_cents is distinct from o.tax_cents
      or p_livemode is distinct from o.stripe_livemode
      or (o.stripe_session_id is not null and o.stripe_session_id<>p_session_id) then raise exception 'payment_mismatch'; end if;
  insert into public.plant_checkout_events(event_id,order_id) values(p_event_id,p_order_id)
    on conflict do nothing returning event_id into inserted_id;
  if inserted_id is null then return jsonb_build_object('duplicate',true,'status',o.status); end if;
  -- Paid is monotonic. Out-of-order failure/expiry cannot undo payment.
  if o.status <> 'paid' then
    update public.plant_online_orders set
      stripe_session_id=p_session_id,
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

-- Public RPCs run as caller, not SECURITY DEFINER. Only the Edge service role
-- may call them; customers and staff cannot forge a paid order via the Data API.
revoke all on function public.plant_begin_order(uuid,text,text,text,integer,text,text,boolean,text) from public,anon,authenticated;
revoke all on function public.plant_attach_session(uuid,text) from public,anon,authenticated;
revoke all on function public.plant_apply_checkout_event(text,uuid,text,text,text,integer,integer,integer,text,boolean,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.plant_begin_order(uuid,text,text,text,integer,text,text,boolean,text) to service_role;
grant execute on function public.plant_attach_session(uuid,text) to service_role;
grant execute on function public.plant_apply_checkout_event(text,uuid,text,text,text,integer,integer,integer,text,boolean,text,text,text,jsonb) to service_role;
