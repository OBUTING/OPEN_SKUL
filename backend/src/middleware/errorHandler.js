const { ZodError } = require('zod');

// Postgres error codes we can turn into a clean, specific client error instead of a generic 500.
// Full list: https://www.postgresql.org/docs/current/errcodes-appendix.html
const PG_ERROR_MAP = {
  '23505': { statusCode: 409, code: 'DUPLICATE', message: 'A record with these details already exists.' },
  '23503': { statusCode: 400, code: 'INVALID_REFERENCE', message: 'This references a record that does not exist.' },
  '23514': { statusCode: 422, code: 'CONSTRAINT_VIOLATION', message: 'That value is not allowed here.' },
  '22P02': { statusCode: 400, code: 'INVALID_INPUT', message: 'One of the values provided is not in the expected format.' },
  '42P01': { statusCode: 500, code: 'SCHEMA_OUT_OF_DATE', message: 'The database is missing a table this feature needs — run "npm run migrate" in backend/ and try again.' },
  '42703': { statusCode: 500, code: 'SCHEMA_OUT_OF_DATE', message: 'The database is missing a column this feature needs — run "npm run migrate" in backend/ and try again.' },
};

// Must be registered LAST in app.js (after all routes) — Express recognises it as an error
// handler by its 4-argument signature.
function errorHandler(err, req, res, next) {
  if (err instanceof ZodError) {
    return res.status(422).json({
      error: {
        message: 'Validation failed.',
        code: 'VALIDATION_ERROR',
        details: err.errors.map(e => ({ path: e.path.join('.'), message: e.message })),
      },
    });
  }

  if (err.code && PG_ERROR_MAP[err.code]) {
    const mapped = PG_ERROR_MAP[err.code];
    return res.status(mapped.statusCode).json({ error: { message: mapped.message, code: mapped.code } });
  }

  const statusCode = err.statusCode || 500;
  const code = err.code || 'INTERNAL_ERROR';

  // A server-side failure whose message was written to be shown (err.expose, e.g. "the mail server rejected the
  // login") keeps its message; every other 5xx stays generic so internals never leak.
  if (statusCode >= 500 && err.expose) {
    return res.status(statusCode).json({ error: { message: err.message, code } });
  }

  if (statusCode >= 500) {
    // Never leak internals to the client, but do log server-side for debugging.
    console.error(err);
    return res.status(500).json({ error: { message: 'Something went wrong on our end.', code: 'INTERNAL_ERROR' } });
  }

  res.status(statusCode).json({ error: { message: err.message, code } });
}

function notFoundHandler(req, res) {
  res.status(404).json({ error: { message: 'Resource not found.', code: 'NOT_FOUND' } });
}

module.exports = { errorHandler, notFoundHandler };
