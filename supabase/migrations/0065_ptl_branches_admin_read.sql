-- ptl_branches only had a "see your own rows" policy -- fine for the PTL
-- dashboard, but it meant Admin's Users page couldn't show which branches a
-- PTL actually covers (RLS silently returned zero rows for anyone else),
-- which is why it fell back to the generic "All branches" label. Add the
-- same admin-read policy pattern already used for brokers/admin_events.
create policy ptl_branches_admin_read on ptl_branches for select to authenticated
  using (is_active_admin());
