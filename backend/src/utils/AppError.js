// A thrown AppError becomes a clean {error:{message,code}} JSON response via errorHandler.js,
// instead of leaking a stack trace to the client.
class AppError extends Error {
  constructor(message, statusCode = 400, code = 'BAD_REQUEST') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

module.exports = AppError;
