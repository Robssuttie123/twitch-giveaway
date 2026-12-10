// Express 4 does not catch errors thrown inside async route handlers.
// Wrapping them sends the error to the error-handling middleware instead of
// leaving the request hanging (or crashing the process).
module.exports = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
