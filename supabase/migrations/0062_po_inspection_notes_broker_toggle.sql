-- PO's inspection notes (case_offers.inspection_notes) already exist and are
-- staff-only by default. Adds a per-case toggle so the PO can decide later
-- whether brokers see them too -- mirrors set_photo_broker_visibility()
-- exactly: only the assigned PO can flip it, only once the case is listed.

alter table case_offers add column if not exists inspection_notes_broker_visible boolean not null default false;

create or replace function set_inspection_notes_broker_visibility(p_case_id uuid, p_visible boolean)
returns case_offers
language plpgsql
security definer
set search_path = public
as $$
declare
  v_offer case_offers;
  v_case cases;
begin
  select * into v_case from cases where id = p_case_id;

  if v_case is null then
    raise exception 'Case not found';
  end if;

  if v_case.assigned_po_id is distinct from auth.uid() then
    raise exception 'Only the assigned Purchase Officer can change inspection notes visibility';
  end if;

  if v_case.status <> 'listed_for_brokers' then
    raise exception 'Inspection notes visibility can only be changed once the case is listed for brokers';
  end if;

  update case_offers
  set inspection_notes_broker_visible = p_visible
  where case_id = p_case_id
  returning * into v_offer;

  if v_offer is null then
    raise exception 'No evaluation found for this case';
  end if;

  return v_offer;
end;
$$;

revoke execute on function set_inspection_notes_broker_visibility(uuid, boolean) from public, anon;
grant execute on function set_inspection_notes_broker_visibility(uuid, boolean) to authenticated;

-- Surface the note to brokers in the marketplace listing, only when approved.
create or replace function broker_marketplace(p_search text default '', p_branch uuid default null, p_view text default 'marketplace', p_page integer default 0, p_sort text default 'newest', p_case_id uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare result jsonb;
begin
  if not is_approved_broker() then raise exception 'Approved broker required'; end if;
  with visible as (
    select c.*, b.name branch_name, o.id own_offer_id,o.amount own_amount,o.status own_status,o.revision own_revision,o.note own_note,o.submitted_at own_submitted_at,
      r.id hold_id,r.broker_id hold_broker,r.expires_at hold_deadline,
      exists(select 1 from broker_reservations h where h.case_id=c.id and h.broker_id=auth.uid()) has_history,
      exists(select 1 from case_photos ph where ph.case_id=c.id and ph.broker_visible and not ph.is_plate_visible) has_photos,
      (select co.inspection_notes from case_offers co where co.case_id = c.id and co.inspection_notes_broker_visible) visible_inspection_notes
    from cases c join branches b on b.id=c.branch_id
    left join broker_offers o on o.case_id=c.id and o.broker_id=auth.uid()
    left join broker_reservations r on r.case_id=c.id and r.status='active'
    where (p_case_id is null or c.id=p_case_id) and (p_branch is null or c.branch_id=p_branch)
      and concat_ws(' ',c.case_ref,c.make,c.model,c.variant) ilike '%' || left(coalesce(p_search,''),100) || '%'
  ), filtered as (
    select *, (status in ('listed_for_brokers','broker_offer_selected') and broker_consent and has_photos) is_listed,
      (hold_id is not null and hold_deadline>now()) reserved
    from visible
  ), eligible as (
    select * from filtered where
      (p_view='marketplace' and is_listed) or
      (p_view='offers' and own_offer_id is not null) or
      (p_view='reservations' and hold_broker=auth.uid() and reserved) or
      (p_view='history' and has_history)
  ), paged as (
    select * from eligible order by
      case when p_sort='year' then registration_year end desc nulls last,
      case when p_sort='mileage' then odometer_km end asc nulls last,
      listed_at desc nulls last,id limit 12 offset greatest(0,least(coalesce(p_page,0),10000))*12
  ) select jsonb_build_object('total',(select count(*) from eligible),'server_now',now(),'items',coalesce(jsonb_agg(jsonb_build_object(
    'id',e.id,'case_ref',e.case_ref,'branch_name',e.branch_name,'make',e.make,'model',e.model,'variant',e.variant,
    'registration_year',e.registration_year,'odometer_km',e.odometer_km,'fuel_type',e.fuel_type,'transmission',e.transmission,
    'availability',case when not e.is_listed then 'unavailable' when e.reserved then 'reserved' else 'open' end,
    'expires_at',case when e.reserved then e.hold_deadline end,
    'reference_price',case when e.is_listed and e.customer_expected_price is not null then e.customer_expected_price + 10000 end,
    'inspection_notes',case when e.is_listed then e.visible_inspection_notes end,
    'own_offer',case when e.own_offer_id is not null then jsonb_build_object('id',e.own_offer_id,'amount',e.own_amount,'status',case when e.hold_id is not null and not e.reserved and e.own_status in ('current','selected') then 'reconfirm' else e.own_status end,'revision',e.own_revision,'note',e.own_note,'submitted_at',e.own_submitted_at) end,
    'photos',case when e.is_listed then (select coalesce(jsonb_agg(jsonb_build_object('id',ph.id,'category',ph.category,'file_size_bytes',ph.file_size_bytes)),'[]') from case_photos ph where ph.case_id=e.id and ph.broker_visible and not ph.is_plate_visible) else '[]'::jsonb end,
    'reservations',(select coalesce(jsonb_agg(jsonb_build_object('id',h.id,'amount',h.amount,'status',case when h.status='active' and h.expires_at<=now() then 'expired' else h.status end,'started_at',h.started_at,'expires_at',h.expires_at,'customer_decision',h.customer_decision,'ended_at',h.ended_at) order by h.started_at desc),'[]') from broker_reservations h where h.case_id=e.id and h.broker_id=auth.uid()),
    'history',(select coalesce(jsonb_agg(jsonb_build_object('id',ev.id,'event_type',ev.event_type,'created_at',ev.created_at,'amount',ev.metadata->'amount') order by ev.created_at desc),'[]') from case_events ev where ev.case_id=e.id and ev.metadata->>'broker_id'=auth.uid()::text)
  )),'[]')) into result from paged e;
  return result;
end $$;
