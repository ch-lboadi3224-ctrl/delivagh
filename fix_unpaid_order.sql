-- Fix the unpaid order from the test
-- Payment succeeded on Paystack but bot didn't detect it

-- Find the order (should be the most recent one for this customer)
SELECT 
    id,
    customer_name,
    items,
    total,
    payment_method,
    payment_status,
    order_status,
    paystack_reference,
    created_at
FROM orders
WHERE customer_phone = 'whatsapp:+233593709856'
AND business_name = 'Mama''s Kitchen'
ORDER BY created_at DESC
LIMIT 1;

-- Update the order to mark as paid
-- Replace 'ORDER_ID_HERE' with the actual order ID from the query above
UPDATE orders
SET 
    payment_status = 'paid',
    paystack_reference = 'i112agxoOmmneбq'
WHERE id = 'ORDER_ID_HERE';

-- Verify the update
SELECT 
    id,
    customer_name,
    items,
    payment_status,
    order_status,
    paystack_reference
FROM orders
WHERE id = 'ORDER_ID_HERE';
