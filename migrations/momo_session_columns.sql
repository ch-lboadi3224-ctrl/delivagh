-- Add columns to customer_sessions table for MoMo payment flow tracking
-- Run this in Supabase SQL Editor

-- Add pending_order_id column to track which order is awaiting payment
ALTER TABLE customer_sessions 
ADD COLUMN IF NOT EXISTS pending_order_id UUID;

-- Add momo_number column to temporarily store the MoMo number during payment flow
ALTER TABLE customer_sessions 
ADD COLUMN IF NOT EXISTS momo_number TEXT;

-- Add momo_network column to store the detected/confirmed network
ALTER TABLE customer_sessions 
ADD COLUMN IF NOT EXISTS momo_network TEXT;

-- Add subaccount_code column to businesses table for Paystack split payments
ALTER TABLE businesses 
ADD COLUMN IF NOT EXISTS subaccount_code TEXT;

-- Add comments for documentation
COMMENT ON COLUMN customer_sessions.pending_order_id IS 'Order ID awaiting MoMo payment after vendor acceptance';
COMMENT ON COLUMN customer_sessions.momo_number IS 'Temporary storage for MoMo number during payment flow';
COMMENT ON COLUMN customer_sessions.momo_network IS 'Detected or confirmed MoMo network (mtn, tgo, att)';
COMMENT ON COLUMN businesses.subaccount_code IS 'Paystack subaccount code for split payments (optional - if missing, charges to main account)';
