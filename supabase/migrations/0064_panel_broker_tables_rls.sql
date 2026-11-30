-- Both policies were "using (true)" for any authenticated user -- any SO,
-- PO, or even a broker's own account could read every other broker's bids
-- directly via the table, not just through the now-locked-down
-- get_panel_broker_bids() RPC. Defense in depth: scope these properly too,
-- mirroring the same role/branch logic the RPC and manager_case_access()
-- already use.

drop policy panel_broker_bids_staff_read on panel_broker_bids;
create policy panel_broker_bids_staff_read on panel_broker_bids for select to authenticated
using (
  exists (
    select 1 from profiles p
    where p.id = auth.uid() and p.role in ('admin', 'broker_coordinator') and p.is_active
  )
  or exists (
    select 1 from cases c
    join ptl_branches pb on pb.branch_id = c.branch_id
    join profiles p on p.id = pb.ptl_id
    where c.id = panel_broker_bids.case_id and pb.ptl_id = auth.uid() and p.role = 'ptl' and p.is_active
  )
);

drop policy panel_brokers_staff_read on panel_brokers;
create policy panel_brokers_staff_read on panel_brokers for select to authenticated
using (
  exists (
    select 1 from profiles p
    where p.id = auth.uid() and p.role in ('admin', 'broker_coordinator', 'ptl') and p.is_active
  )
);
