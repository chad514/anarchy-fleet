/* ======================================================================
   Fleet Manager — connection settings.  THIS IS THE ONLY FILE YOU EDIT.
   Supabase dashboard > Project Settings > API (or "Connect"):
     - Project URL           -> supabaseUrl
     - anon / public API key -> supabaseAnonKey   (the "anon" or "publishable" key)
   NEVER put the service_role / secret key here: this file is public.
   ====================================================================== */
window.FLEET_CONFIG = {
  supabaseUrl: 'https://tzwmnqymsfveqyjsnblm.supabase.co',          // e.g. 'https://abcdefghijklmnop.supabase.co'
  supabaseAnonKey: 'sb_publishable_ZVTZiUkckfl6obdu49srOg_adpggsQI',      // e.g. 'eyJhbGciOi...'  (long text) or 'sb_publishable_...'
  syncIntervalSeconds: 60   // how often to sync automatically while the app is open
};
