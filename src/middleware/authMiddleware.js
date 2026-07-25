function ensureAuthenticated(req, res, next) {
  if (req.isAuthenticated && req.isAuthenticated()) {
    return next();
  }
  res.redirect('/');
}

// Must run AFTER ensureAuthenticated so req.user is guaranteed to exist.
// Compares against ADMIN_TWITCH_ID env var so the ID never lives in source control.
function ensureAdmin(req, res, next) {
  const adminId = process.env.ADMIN_TWITCH_ID;

  if (adminId && req.user && String(req.user.twitchId) === String(adminId)) {
    return next();
  }

  // Deliberately a plain 404 (not a redirect/403) so the route's existence
  // isn't revealed to anyone who isn't you.
  return res.status(404).send('Not Found');
}

module.exports = { ensureAuthenticated, ensureAdmin };