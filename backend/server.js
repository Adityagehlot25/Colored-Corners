require('dotenv').config();
require('./src/models');

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const sequelize = require('./src/config/database');
const { runMigrations, assertNoPendingMigrations } = require('./src/migrations/migrator');

const paymentRoutes = require('./src/routes/paymentRoutes');
const orderRoutes = require('./src/routes/orderRoutes');
const authRoutes = require('./src/routes/authRoutes');
const addressRoutes = require('./src/routes/addressRoutes');
const productRoutes = require('./src/routes/productRoutes');
const mediaRoutes = require('./src/routes/mediaRoutes');
const { globalLimiter } = require('./src/middlewares/rateLimiter');
const cartRoutes = require('./src/routes/cartRoutes');
const adminRoutes = require('./src/routes/adminRoutes');
const reviewRoutes = require('./src/routes/reviewRoutes');
const webhookController = require('./src/controllers/webhookController');
const { startReconciliationWorker } = require('./src/services/reconcileWorker');

const app = express();

// --- SECURITY & BODY PARSERS ---
app.use(helmet());
app.use(cors());

// Mount Razorpay webhook BEFORE express.json() so HMAC verification runs on exact raw request bytes
app.post(
  '/payments/webhook',
  express.raw({ type: 'application/json', limit: '256kb' }),
  webhookController.handleRazorpayWebhook
);

// Parses incoming JSON payloads with bounded size limit
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));

// --- RESOLVED ROUTES ---
app.use('/payments', paymentRoutes);
app.use('/orders', orderRoutes);
app.use('/auth', authRoutes);
app.use('/addresses', globalLimiter, addressRoutes);

app.use('/products', globalLimiter, productRoutes);
app.use('/media', mediaRoutes);
app.use('/cart', globalLimiter, cartRoutes);
app.use('/admin', adminRoutes);
app.use('/reviews', reviewRoutes);

// Quick Health Check Route
app.get('/ping', (req, res) => {
  res.status(200).send('Server is alive and breathing! 🏓');
});

// Centralized body-parser & unexpected error handler (prevents raw stack trace / SQL leakage)
app.use((err, req, res, next) => {
  if (err && (err.type === 'entity.too.large' || err.status === 413)) {
    return res.status(413).json({ message: 'Request payload exceeds the maximum permitted size.' });
  }
  if (err && err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ message: 'Malformed JSON request body.' });
  }
  if (err) {
    console.error('Unhandled Server Error:', err);
    return res.status(500).json({ message: 'Internal server error.' });
  }
  return next();
});

const PORT = Number(process.env.PORT) || 8080;

const startServer = async () => {
  try {
    console.log('⏳ Attempting to connect to PostgreSQL...');
    await sequelize.authenticate();
    console.log('🐘 PostgreSQL connected successfully!');

    if (process.env.NODE_ENV === 'production') {
      console.log('⏳ Verifying applied database migrations...');
      await assertNoPendingMigrations(sequelize);
      console.log('🗄️ Database migrations verified!');
    } else {
      console.log('⏳ Applying pending database migrations...');
      const { executed } = await runMigrations(sequelize);
      if (executed.length > 0) {
        console.log(`🗄️ Applied migrations: ${executed.join(', ')}`);
      } else {
        console.log('🗄️ Database schema up to date!');
      }
    }

    const server = app.listen(PORT, () => {
      console.log(`🚀 Server locked and loaded on http://localhost:${PORT}`);
      startReconciliationWorker();
    });

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`🔥 ERROR: Port ${PORT} is already in use by another program!`);
        process.exit(1);
      } else {
        console.error('🔥 Server Error:', err);
      }
    });

    return server;
  } catch (error) {
    console.error('❌ FATAL BOOT ERROR:', error.message);
    console.error('Did you start your PostgreSQL server? Check your .env DATABASE_URL!');
    process.exit(1);
  }
};

if (require.main === module) {
  startServer();
}

module.exports = { app, startServer };
