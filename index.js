require('dotenv').config();
const express = require('express');
const cors = require('cors');
const supabase = require('./services/supabase');

const app = express();
// Must be before express.json() — Paystack webhook needs raw body
app.use('/payment/webhook', express.raw({ type: 'application/json' }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cors({
    origin: [
        'https://delivagh-dashboard-pi.vercel.app',
        'http://localhost:5173',
        'http://localhost:5174'
    ],
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization']
}));

// Test Supabase connection
async function testDB() {
    const { data, error } = await supabase.from('businesses').select('*');
    if (error) {
        console.log('Supabase connection failed:', error.message);
    } else {
        console.log('Supabase connected successfully!');
    }
}
testDB();

// Routes
const whatsappRoutes = require('./routes/whatsapp');
app.use('/whatsapp', whatsappRoutes);

const paymentRoutes = require('./routes/payment');
app.use('/payment', paymentRoutes);

app.get('/', (req, res) => {
    res.send('DelivaGH API is running!');
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log('Server running on port ' + PORT);
});