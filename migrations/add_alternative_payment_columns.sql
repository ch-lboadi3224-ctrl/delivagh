-- Add alternative payment columns for AirtelTigo/Telecel fallback
-- Supports cash payments and manual MoMo verification

-- Add momo_number to businesses table
ALTER TABLE businesses 
ADD COLUMN IF NOT EXISTS momo_number TEXT;

COMMENT ON COLUMN businesses.momo_number IS 'Vendor MoMo number for direct payments (separate from contact_number)';

-- Add payment screenshot URL to orders table
ALTER TABLE orders
ADD COLUMN IF NOT EXISTS payment_screenshot_url TEXT;

COMMENT ON COLUMN orders.payment_screenshot_url IS 'URL to payment screenshot uploaded by customer (for manual_momo payments)';

-- Create index for efficient queries on manual payment orders
CREATE INDEX IF NOT EXISTS idx_orders_manual_payment 
ON orders(payment_method, payment_status) 
WHERE payment_method IN ('manual_momo', 'cash');
