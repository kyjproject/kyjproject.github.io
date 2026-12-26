-- A proposed question can come from two places: the cloud API's
-- propose_question action (always has a logged-in proposed_by), or the
-- site owner adding one locally via tools/add_question.html straight into
-- the staging file (no login involved, so no proposed_by). The initial
-- schema only accounted for the first case.
alter table proposed_questions alter column proposed_by drop not null;
