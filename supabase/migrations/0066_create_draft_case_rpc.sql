-- Clicking "New Case" did two separate round trips (select profiles.branch_id,
-- then insert into cases) before even starting the redirect to the new
-- case's page. Combine both into one database call -- this plus a loading
-- screen and a disabled/pending submit button are the fix for "New Case
-- feels slow with no feedback, so people click it repeatedly" (which is
-- almost certainly how one account ended up with 200+ blank draft cases).
create or replace function create_draft_case()
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_branch_id uuid;
  v_case_id uuid;
begin
  if current_profile_role() != 'sales_officer' then
    raise exception 'Only Sales Officers can create cases';
  end if;

  v_branch_id := current_profile_branch();

  if v_branch_id is null then
    raise exception 'No branch assigned to your account';
  end if;

  insert into cases (sales_officer_id, branch_id, status)
  values (auth.uid(), v_branch_id, 'draft')
  returning id into v_case_id;

  return v_case_id;
end;
$$;

revoke execute on function create_draft_case() from public, anon;
grant execute on function create_draft_case() to authenticated;
