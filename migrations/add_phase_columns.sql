-- Add new phase-based columns to customer_sessions table
ALTER TABLE customer_sessions 
ADD COLUMN IF NOT EXISTS phase TEXT DEFAULT 'idle',
ADD COLUMN IF NOT EXISTS cart JSONB DEFAULT '[]',
ADD COLUMN IF NOT EXISTS delivery_type TEXT,
ADD COLUMN IF NOT EXISTS delivery_address TEXT,
ADD COLUMN IF NOT EXISTS momo_number TEXT,
ADD COLUMN IF NOT EXISTS contact_phone TEXT,
ADD COLUMN IF NOT EXISTS awaiting_text_choice BOOLEAN DEFAULT FALSE,
ADD COLUMN IF NOT EXISTS last_order_total NUMERIC,
ADD COLUMN IF NOT EXISTS pending_item JSONB;

-- Add index on phase for faster queries
CREATE INDEX IF NOT EXISTS idx_customer_sessions_phase ON customer_sessions(phase);

-- Add index on customer_phone + business_name for faster lookups
CREATE INDEX IF NOT EXISTS idx_customer_sessions_phone_business ON customer_sessions(customer_phone, business_name);
