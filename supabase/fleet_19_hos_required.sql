-- fleet_19_hos_required
-- Add Hours of Service (HOS) as a required safety ticket type.
-- Idempotent: appends to settings.required_tickets only if it is not already listed.
-- Bumps synced_at so devices pick up the change.
update public.settings
   set required_tickets = coalesce(required_tickets, '{}'::text[]) || array['Hours of Service (HOS)']::text[],
       updated_at = now(),
       synced_at = now()
 where not (coalesce(required_tickets, '{}'::text[]) @> array['Hours of Service (HOS)']::text[]);
