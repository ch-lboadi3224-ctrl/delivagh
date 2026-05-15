-- Run in Supabase SQL editor before deploying Flow registration
CREATE TABLE IF NOT EXISTS customers (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    phone text UNIQUE NOT NULL,
    full_name text,
    first_name text,
    email text,
    registered_at timestamptz DEFAULT now()
);

ALTER TABLE customer_sessions ADD COLUMN IF NOT EXISTS customer_first_name text;
