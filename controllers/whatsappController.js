const supabase = require('../services/supabase');
const twilio = require('twilio');



async function handleIncomingMessage(req, res) {
    const client = twilio(
        process.env.TWILIO_ACCOUNT_SID,
        process.env.TWILIO_AUTH_TOKEN
    );

  const incomingMsg = req.body.Body?.trim();
  const fromNumber = req.body.From;
  const toNumber = req.body.To;

  console.log(`Message from ${fromNumber}: ${incomingMsg}`);

  let replyMessage = '';

  if (!incomingMsg) {
    replyMessage = 'Welcome to DelivaGH! Please send your order.';
  } else if (incomingMsg.toLowerCase() === 'hi' || 
             incomingMsg.toLowerCase() === 'hello') {
    replyMessage = `Welcome to DelivaGH! 
    
Please reply with your order. Example:
"2x Jollof Rice, 1x Chicken"`;

  } else if (incomingMsg.toLowerCase().startsWith('order:')) {
    // Extract order details
    const orderItems = incomingMsg.substring(6).trim();

    // Save order to Supabase
    const { data, error } = await supabase
      .from('orders')
      .insert([{
        customer_phone: fromNumber,
        items: orderItems,
        status: 'pending',
        payment_status: 'unpaid'
      }])
      .select();

    if (error) {
      console.log('Order save error:', error.message);
      replyMessage = 'Sorry, there was an error placing your order. Please try again.';
    } else {
      const orderId = data[0].id.substring(0, 8).toUpperCase();
      replyMessage = `Order received! 
      
Order ID: #${orderId}
Items: ${orderItems}
Status: Pending

We will confirm your order shortly!`;
    }

  } else {
    replyMessage = `Please start your order with "Order:" 
    
Example: "Order: 2x Jollof Rice, 1x Water"`;
  }

  // Send reply via Twilio
  const twiml = new twilio.twiml.MessagingResponse();
  twiml.message(replyMessage);

  res.writeHead(200, { 'Content-Type': 'text/xml' });
  res.end(twiml.toString());
}

module.exports = { handleIncomingMessage };