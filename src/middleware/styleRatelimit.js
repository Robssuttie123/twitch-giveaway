const rateLimit = require('express-rate-limit');

// Style changes are saved as the streamer adjusts sliders (the page waits for a pause
// between changes), so this is more generous than the button limiter. Counted per streamer.
module.exports = rateLimit({
  windowMs: 10 * 1000,
  max: 20,
  keyGenerator: (req) => (req.user && req.user.id ? `user:${req.user.id}` : req.ip),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ ok: false, error: 'Too many changes at once, please wait a moment.' })
});
