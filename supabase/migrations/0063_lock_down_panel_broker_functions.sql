-- The panel-broker/WhatsApp-bidding migration (0060) never revoked the
-- Postgres default of "PUBLIC can execute any new function" -- every other
-- function in this codebase explicitly revokes execute from public/anon
-- right after creation, these three didn't. Result: anyone, logged in or
-- not, could read every case's broker bids (names/phones/amounts) and --
-- worse -- fabricate or overwrite a bid for any case using nothing but the
-- public anon key already embedded in the app's JS bundle.

-- 1. get_panel_broker_bids: add the same staff-authorization check every
--    other case-scoped read function already uses (marketplace_staff_access
--    covers PTL-scoped-to-their-branches + Broker Coordinator, exactly who
--    the UI shows this to), then lock the grant down to authenticated only.
create or replace function get_panel_broker_bids(p_case_id uuid)
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $$
declare
  v_bids jsonb;
begin
  if not marketplace_staff_access(p_case_id) then
    raise exception 'Not authorized';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', b.id,
    'broker_name', b.broker_name,
    'broker_mobile', b.broker_mobile,
    'place', coalesce(pb.place, 'Kochi'),
    'bid_amount', b.bid_amount,
    'raw_message', b.raw_message,
    'received_at', b.received_at
  ) order by b.bid_amount desc, b.received_at asc), '[]'::jsonb)
  into v_bids
  from panel_broker_bids b
  left join panel_brokers pb on pb.id = b.panel_broker_id or pb.mobile = b.broker_mobile
  where b.case_id = p_case_id;

  return v_bids;
end;
$$;

revoke execute on function get_panel_broker_bids(uuid) from public, anon;
grant execute on function get_panel_broker_bids(uuid) to authenticated;

-- 2. record_panel_broker_bid: this is an internal bridge the webhook calls
--    with the service-role client -- no browser session, staff or broker,
--    should ever be able to call it directly. Revoke from anon AND
--    authenticated (not the usual "revoke anon, grant authenticated"
--    pattern -- nobody logged into the app should reach this one either).
revoke execute on function record_panel_broker_bid(uuid, text, numeric, text) from public, anon, authenticated;

-- 3. ptl_broadcast_case_to_panel_brokers: already checks the caller's role
--    and branch coverage internally, so this was over-permissioned rather
--    than actively exploitable -- bring it in line with how every other
--    staff RPC in this codebase is locked down.
revoke execute on function ptl_broadcast_case_to_panel_brokers(uuid, uuid[]) from public, anon;
grant execute on function ptl_broadcast_case_to_panel_brokers(uuid, uuid[]) to authenticated;
