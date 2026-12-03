-- fleet_33: hide extra-provincial / US DOT / lease / oversize binder requirements.
-- The requirement catalogue lives in js/binder.js (not a database table). This
-- migration is a no-op on purpose: do not delete or update binder_docs rows or
-- storage.objects. If a unit already has files under these item keys they stay
-- in place and are simply no longer shown in the app:
--   irp, ifta, eld, blank_logs, usdot, mcs90, ucr, lease, oversize, trip_permit
-- Unit flag columns (extra_provincial, crosses_us, leased, oversize) and any
-- leftover keys in settings.binder_defaults are left as-is so no data is lost.
-- Not applied. Apply only after Chad approves a live deploy.

do $$
begin
  -- no-op: leave binder_docs and storage intact
  null;
end $$;
