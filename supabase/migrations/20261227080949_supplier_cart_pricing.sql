-- Additive v4-compatible supplier pricing; no existing rows or functions changed.
create function public.plant_begin_supplier_cart_order_v4(
  p_request_id uuid, p_lines jsonb, p_fulfilment text, p_rate_key text,
  p_livemode boolean, p_tax_rate_id text, p_round_per_order boolean default false
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  o public.plant_cart_orders;
  line jsonb;
  lines jsonb := '[]'::jsonb;
  seen text[] := '{}';
  item text; name text; size text; qty integer;
  unit_price integer; line_gross integer; line_tax integer;
  gross integer; tax integer; postage integer;
  fingerprint text; n integer; global_key text; client_limit_key text;
  bucket_start timestamptz := date_trunc('hour',now()) + floor(extract(minute from now())/10)*interval '10 minutes';
begin
  if p_request_id is null or jsonb_typeof(p_lines) is distinct from 'array'
      or p_fulfilment is null or p_fulfilment not in ('pickup','post')
      or p_livemode is null or p_round_per_order is null
      or p_rate_key is null or p_rate_key !~ '^[0-9a-f]{64}$'
      or p_tax_rate_id is null or p_tax_rate_id !~ '^txr_[A-Za-z0-9]+$' then
    raise exception 'invalid_order' using errcode='22023';
  end if;
  if jsonb_array_length(p_lines) not between 1 and 99 then
    raise exception 'invalid_order' using errcode='22023';
  end if;

  -- Postage retains its $12.68 net and $1.27 tax allocation in either mode.
  -- Start the cumulative calculation here so only plants absorb rounding.
  postage := case when p_fulfilment='post' then 1268 else 0 end;
  tax := round(postage::numeric/10)::integer;
  gross := postage + tax;
  for line in select value from jsonb_array_elements(p_lines) order by value->>'item_id' loop
    item := line->>'item_id';
    name := line->>'scientific_name';
    size := line->>'plant_size';
    if jsonb_typeof(line) <> 'object' or item is null or item !~ '^pop-[0-9a-f]{24}$' or item=any(seen)
        or jsonb_typeof(line->'scientific_name') is distinct from 'string'
        or length(name) not between 1 and 120 or length(btrim(name))=0
        or size is null or size not in ('tubestock','14cm') or (size='14cm' and p_fulfilment='post')
        or jsonb_typeof(line->'quantity') is distinct from 'number' or (line->>'quantity') !~ '^[0-9]{1,3}$' then
      raise exception 'invalid_order' using errcode='22023';
    end if;
    qty := (line->>'quantity')::integer;
    if qty not between 1 and 100 then raise exception 'invalid_order' using errcode='22023'; end if;
    seen := array_append(seen,item);
    -- Only the service role can call this RPC. The edge handler passes the
    -- exact server-side allowlisted offer price, never a browser price.
    if jsonb_typeof(line->'unit_price_cents') is distinct from 'number'
        or (line->>'unit_price_cents') !~ '^[0-9]{3,4}$' then
      raise exception 'invalid_order' using errcode='22023';
    end if;
    unit_price := (line->>'unit_price_cents')::integer;
    if (size='tubestock' and unit_price<>440) or
       (size='14cm' and unit_price not in (2200,3300)) then
      raise exception 'invalid_order' using errcode='22023';
    end if;
    line_gross := unit_price * qty;
    gross := gross + line_gross;
    line_tax := case when p_round_per_order then round(gross::numeric/11)::integer - tax
                     else round(line_gross::numeric/11)::integer end;
    tax := tax + line_tax;
    -- The unit tax is informational. Use tax_cents for the extended line.
    lines := lines || jsonb_build_array(jsonb_build_object(
      'item_id',item, 'scientific_name',name, 'plant_size',size, 'quantity',qty,
      'unit_price_cents',unit_price, 'unit_gst_cents',round(unit_price::numeric/11)::integer,
      'subtotal_cents',line_gross-line_tax, 'tax_cents',line_tax, 'total_cents',line_gross,
      'round_per_order',p_round_per_order));
  end loop;
  fingerprint := encode(sha256(convert_to(jsonb_build_object(
    'version',4, 'lines',lines, 'fulfilment',p_fulfilment, 'livemode',p_livemode,
    'tax_rate',p_tax_rate_id, 'round_per_order',p_round_per_order
  )::text,'UTF8')),'hex');

  -- All four entry points share this lock. An older checkout may retry only
  -- through its original pricing path, even when the plant list is identical.
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
  if exists(select 1 from public.plant_online_orders where request_id=p_request_id) then
    raise exception 'request_id_conflict' using errcode='22023';
  end if;
  select * into o from public.plant_cart_orders where request_id=p_request_id for update;
  if found then
    if o.pricing_version is distinct from 4 or o.tax_mode <> 'au_gst_inclusive' or o.cart_hash <> fingerprint or o.line_items <> lines
        or o.fulfilment <> p_fulfilment or o.stripe_livemode <> p_livemode or o.stripe_tax_rate_id <> p_tax_rate_id then
      raise exception 'request_id_conflict' using errcode='22023';
    end if;
    return jsonb_build_object('version',4,'order',to_jsonb(o));
  end if;

  -- Share the v2 and v3 quotas, without charging retries. Sandbox remains separate.
  global_key := case when p_livemode then 'global' else 'test:global' end;
  client_limit_key := case when p_livemode then p_rate_key else 'test:'||p_rate_key end;
  insert into public.plant_checkout_limits values(global_key,bucket_start,1)
    on conflict(client_key,bucket) do update set attempts=public.plant_checkout_limits.attempts+1 returning attempts into n;
  if n>100 then raise exception 'rate_limited' using errcode='P0001'; end if;
  insert into public.plant_checkout_limits values(client_limit_key,bucket_start,1)
    on conflict(client_key,bucket) do update set attempts=public.plant_checkout_limits.attempts+1 returning attempts into n;
  if n>12 then raise exception 'rate_limited' using errcode='P0001'; end if;
  delete from public.plant_checkout_limits where bucket < now()-interval '1 day';

  insert into public.plant_cart_orders(
    request_id,line_items,cart_hash,fulfilment,pickup_studio,shipping_cents,
    subtotal_cents,tax_cents,stripe_livemode,stripe_tax_rate_id,tax_mode,pricing_version
  ) values (
    p_request_id,lines,fingerprint,p_fulfilment,case when p_fulfilment='pickup' then 'hawthorn' end,
    postage,gross-tax,tax,p_livemode,p_tax_rate_id,'au_gst_inclusive',4
  ) returning * into o;
  return jsonb_build_object('version',4,'order',to_jsonb(o));
end $$;

revoke all on function public.plant_begin_supplier_cart_order_v4(uuid,jsonb,text,text,boolean,text,boolean) from public,anon,authenticated;
grant execute on function public.plant_begin_supplier_cart_order_v4(uuid,jsonb,text,text,boolean,text,boolean) to service_role;
