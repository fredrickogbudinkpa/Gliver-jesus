
// ============================================
// GLIVER SWIFT CARGO HUB - FLUTTERWAVE WEBHOOK
// Node.js + Express - Deploy to Render / Railway / Vercel
// This verifies payment for real, so orders auto-confirm
// even if customer closes the page.
// ============================================
require('dotenv').config();
const express = require('express');
const crypto = require('crypto');
const axios = require('axios');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(express.json());

// --- ENV VARS (set in Render Dashboard, NEVER in frontend) ---
// FLUTTERWAVE_SECRET_KEY = your Flutterwave SECRET key
// FLUTTERWAVE_SECRET_HASH = any secret word you make up, e.g. gliver-webhook-2026
// SUPABASE_URL = https://xxxx.supabase.co
// SUPABASE_SERVICE_KEY = service_role key (BACKEND ONLY, never frontend)
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

// 1. HEALTH CHECK
app.get('/', (req, res) => res.send('Gliver Webhook is live'));

// 2. FLUTTERWAVE WEBHOOK
app.post('/webhook/flutterwave', async (req, res) => {
  try {
    // A. Verify it really came from Flutterwave
    const signature = req.headers['verif-hash'];
    if (!signature || signature !== process.env.FLUTTERWAVE_SECRET_HASH) {
      return res.status(401).send('Invalid signature');
    }

    const event = req.body;
    const data = event.data;

    // Only handle successful charges
    if (event.event !== 'charge.completed' || data.status !== 'successful') {
      return res.status(200).send('Ignored');
    }

    const tx_ref = data.tx_ref;
    const flutterwave_tx_id = String(data.id);
    const amountPaid = data.amount;

    // B. Find order by tx_ref in Supabase (orders OR deliveries)
    const { data: order } = await supabase.from('orders').select('*').eq('tx_ref', tx_ref).single();
    const { data: delivery } = await supabase.from('deliveries').select('*').eq('tx_ref', tx_ref).single();
    const record = order || delivery;
    const table = order ? 'orders' : 'deliveries';
    if (!record) return res.status(200).send('Order not found, but verified');

    // C. VERIFY WITH FLUTTERWAVE API (never trust webhook alone)
    const verify = await axios.get(
      `https://api.flutterwave.com/v3/transactions/${flutterwave_tx_id}/verify`,
      { headers: { Authorization: `Bearer ${process.env.FLUTTERWAVE_SECRET_KEY}` } }
    );
    const v = verify.data.data;
    if (v.status !== 'successful' || v.tx_ref !== tx_ref || Number(v.amount) < Number(record.total || record.fee)) {
      return res.status(200).send('Amount mismatch - not confirmed');
    }

    // D. MARK AS PAID + CONFIRMED - customer + rider will see it instantly
    await supabase.from(table).update({
      payment_status: 'paid',
      order_status: table === 'orders' ? 'confirmed' : undefined,
      status: table === 'deliveries' ? 'confirmed' : undefined,
    }).eq('tx_ref', tx_ref);

    // E. Generate delivery code if order doesn't have one
    if (table === 'orders' && !record.delivery_code) {
      const code = String(Math.floor(100000 + Math.random() * 900000));
      await supabase.from('orders').update({ delivery_code: code }).eq('tx_ref', tx_ref);
    }
    if (table === 'deliveries' && !record.delivery_code) {
      const code = String(Math.floor(100000 + Math.random() * 900000));
      await supabase.from('deliveries').update({ delivery_code: code }).eq('tx_ref', tx_ref);
    }

    return res.status(200).send('OK - Order confirmed');
  } catch (e) {
    console.error(e);
    return res.status(500).send('Error');
  }
});

// 3. MANUAL VERIFY (for frontend fallback: /verify?tx_ref=xxx)
app.get('/verify', async (req, res) => {
  const { tx_ref } = req.query;
  const { data } = await supabase.from('orders').select('*').eq('tx_ref', tx_ref).single();
  if (data) return res.json({ payment_status: data.payment_status, order_status: data.order_status });
  const d2 = await supabase.from('deliveries').select('*').eq('tx_ref', tx_ref).single();
  return res.json(d2.data || { error: 'not found' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Running on ' + PORT));
