// Wraps an async route handler so thrown errors/rejected promises reach errorHandler.js
// instead of crashing the process or hanging the request.
module.exports = function asyncHandler(fn) {
  return function (req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
};
