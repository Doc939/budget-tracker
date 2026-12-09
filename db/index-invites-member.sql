-- Non-destructive follow-up for the invitation -> named member foreign key.
create index if not exists budget_invites_member on budget_private.invites(member_id);
