-- Add paystack_reference column to customer_sessions table
-- This stores the Paystack transaction reference when OTP is required

ALTER TABLE customer_sessions 
ADD COLUMN IF NOT EXISTS paystack_reference text;

-- Add comment for documentation
COMMENT ON COLUMN customer_sessions.paystack_reference IS 'Paystack transaction reference for OTP verification';
