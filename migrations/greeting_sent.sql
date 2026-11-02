-- Add greeting_sent column to customer_sessions table
-- Tracks whether the vendor's custom bot greeting has been sent in the current session
ALTER TABLE customer_sessions ADD COLUMN IF NOT EXISTS greeting_sent BOOLEAN DEFAULT false;
