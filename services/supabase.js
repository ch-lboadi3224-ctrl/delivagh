const { createClient } = require('@supabase/supabase-js');

// The bot is a trusted server, so it uses the service role key (bypasses row
// level security). Browsers only ever get the public key, which RLS restricts.
// SUPABASE_KEY stays as a fallback so an environment without the service key
// keeps working until it is added.
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY;
if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
  console.warn('[supabase] SUPABASE_SERVICE_ROLE_KEY is not set: using SUPABASE_KEY, which stops working once RLS is on');
}

const supabase = createClient(process.env.SUPABASE_URL, key, {
  auth: { persistSession: false, autoRefreshToken: false },
});

module.exports = supabase;
