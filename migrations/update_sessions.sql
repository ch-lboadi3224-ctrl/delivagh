-- Update customer_sessions table to add order context columns
-- These columns store recent order info for AI context

-- Add columns if they don't exist
ALTER TABLE customer_sessions 
ADD COLUMN IF NOT EXISTS last_order_id UUID,
ADD COLUMN IF NOT EXISTS last_order_items TEXT,
ADD COLUMN IF NOT EXISTS last_order_total NUMERIC(10,2),
ADD COLUMN IF NOT EXISTS last_order_time TIMESTAMPTZ;

-- Add index for efficient queries
CREATE INDEX IF NOT EXISTS idx_customer_sessions_last_order 
ON customer_sessions(customer_phone, business_name, last_order_time);

-- Add comments
COMMENT ON COLUMN customer_sessions.last_order_id IS 'Most recent order ID for context';
COMMENT ON COLUMN customer_sessions.last_order_items IS 'Order items summary for AI context';
COMMENT ON COLUMN customer_sessions.last_order_total IS 'Order total for reference';
COMMENT ON COLUMN customer_sessions.last_order_time IS 'When order was placed';
