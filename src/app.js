const express = require('express');
const session = require('express-session');
const pgSession = require('connect-pg-simple')(session);
const passport = require('passport');
const path = require('path');
require('dotenv').config();

const authRoutes = require('./routes/auth');
const dashboardRoutes = require('./routes/dashboard');
const overlayRoutes = require('./routes/overlay');
const adminRoutes = require('./routes/admin');

const app = express();
app.set('trust proxy', 1);

// Health check for Render. Must come before the HTTPS redirect (Render's checks
// arrive over plain HTTP) and before sessions, so it never touches the database.
app.get('/healthz', (req, res) => res.status(200).send('ok'));

app.use(express.static(path.join(__dirname, '../public')));

// Redirect HTTP and www to https://thesimplegiveaway.com
app.use((req, res, next) => {
  if (process.env.NODE_ENV === 'production') {
    const isHttps = req.headers['x-forwarded-proto'] === 'https';
    const isWww = req.hostname.startsWith('www.');

    if (!isHttps || isWww) {
      return res.redirect(301, `https://thesimplegiveaway.com${req.url}`);
    }
  }
  next();
});

// Static and view setup
app.use('/', overlayRoutes);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use(express.urlencoded({ extended: true }));
app.use(express.json({ limit: '8kb' })); // overlay style saves

app.use(session({
  store: new pgSession({
    conObject: {
      connectionString: process.env.DATABASE_URL,
      ssl: {
        rejectUnauthorized: false
      }
    },
    tableName: 'user_sessions',
    createTableIfMissing: true
  }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: process.env.NODE_ENV === 'production',
    httpOnly: true,
    sameSite: 'lax', // other sites can't submit forms to your dashboard with the streamer's cookie
    maxAge: 1000 * 60 * 60 * 24 * 7 // 1 week
  }
}));

// Legal page
app.get('/privacy', (req, res) => {
  res.render('privacy');
});

app.use(passport.initialize());
app.use(passport.session());
app.use('/', authRoutes);
app.use('/', dashboardRoutes);
app.use('/', adminRoutes);

app.get('/setup', (req, res) => {
  res.render('setup', { user: req.user });
});

app.get('/', (req, res) => {
  res.render('home', { user: req.user });
});

app.use((err, req, res, next) => {
  if (res.headersSent) { console.error("❌ Unhandled error:", err); return next(err); }
  // A request the server can't use (bad JSON, body too large) is the sender's problem, not a crash.
  if (err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({ ok: false, error: 'Request could not be processed.' });
  }
  console.error("❌ Unhandled error:", err);
  // Details stay in the server logs; visitors only see a generic message.
  res.status(500).send('<h1>Something went wrong</h1><p>Please try again in a moment.</p><p><a href="/">Back to home</a></p>');
});

// ✅ Start server with side effects (HTTP + Socket.IO)
require('./server');

module.exports = app;
