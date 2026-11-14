-- The 5 required angles are front/rear/left/right/interior_odometer, but
-- front and rear are automatically flagged plate-visible (withheld from
-- brokers) -- so only 3 of the 5 ever actually reach a broker listing.
-- Add a 6th required angle, category 'other', which is never plate-flagged
-- (PoCaseWorkspace.tsx only auto-flags 'front'/'rear'), bringing the
-- guaranteed broker-visible count to 4 without touching the plate-privacy
-- rule itself.
create or replace function submit_po_evaluation(
  p_case_id uuid,
  p_inspection_completed boolean,
  p_inspection_notes text,
  p_offer_price numeric,
  p_make text,
  p_model text,
  p_variant text,
  p_color text,
  p_registration_year int,
  p_fuel_type fuel_type,
  p_transmission transmission_type,
  p_odometer_km int,
  p_ownership_count int,
  p_has_loan boolean,
  p_lender_note text
)
returns cases
language plpgsql
security definer
set search_path = public
as $$
declare
  v_case cases;
begin
  select * into v_case from cases where id = p_case_id for update;

  if v_case is null then
    raise exception 'Case not found';
  end if;

  if v_case.assigned_po_id != auth.uid() then
    raise exception 'Not authorized to evaluate this case';
  end if;

  if v_case.status != 'pending_evaluation' then
    raise exception 'Case is not awaiting evaluation';
  end if;

  if p_inspection_completed is distinct from true then
    raise exception 'Physical inspection must be confirmed before submitting';
  end if;

  if p_offer_price is null or p_offer_price <= 0 then
    raise exception 'Offer price must be greater than zero';
  end if;

  if p_make is null or length(trim(p_make)) = 0 then
    raise exception 'Make is required';
  end if;

  if p_model is null or length(trim(p_model)) = 0 then
    raise exception 'Model is required';
  end if;

  if p_fuel_type is null then
    raise exception 'Fuel type is required';
  end if;

  if p_transmission is null then
    raise exception 'Transmission is required';
  end if;

  if p_odometer_km is null or p_odometer_km < 0 or p_odometer_km > 999999 then
    raise exception 'A valid odometer reading is required';
  end if;

  if p_has_loan is null then
    raise exception 'Loan / hypothecation status is required';
  end if;

  if p_registration_year is null or p_registration_year < 1980 or p_registration_year > extract(year from now()) then
    raise exception 'A valid year of manufacture is required';
  end if;

  if p_ownership_count is null or p_ownership_count < 1 or p_ownership_count > 10 then
    raise exception 'A valid ownership count is required';
  end if;

  if (
    select count(distinct category) from case_photos
    where case_id = p_case_id and category in ('front', 'rear', 'left', 'right', 'interior_odometer', 'other')
  ) < 6 then
    raise exception 'All 6 required angle photos (front, rear, left, right, interior/odometer, additional) are required';
  end if;

  update cases
  set make = trim(p_make),
      model = trim(p_model),
      variant = nullif(trim(coalesce(p_variant, '')), ''),
      color = nullif(trim(coalesce(p_color, '')), ''),
      registration_year = p_registration_year,
      fuel_type = p_fuel_type,
      transmission = p_transmission,
      odometer_km = p_odometer_km,
      ownership_count = p_ownership_count,
      has_loan = p_has_loan,
      lender_note = nullif(trim(coalesce(p_lender_note, '')), '')
  where id = p_case_id;

  insert into case_offers (case_id, purchase_officer_id, inspection_completed, inspection_notes, offer_price)
  values (p_case_id, auth.uid(), p_inspection_completed, p_inspection_notes, p_offer_price);

  update cases
  set status = 'pending_customer_decision'
  where id = p_case_id
  returning * into v_case;

  insert into case_events (case_id, event_type, actor_id, actor_role, metadata)
  values (p_case_id, 'evaluation_submitted', auth.uid(), 'purchase_officer', jsonb_build_object('offer_price', p_offer_price));

  return v_case;
end;
$$;
