// Usage: router.post('/', validate({ body: createStudentSchema }), controller)
// Throws ZodError on failure, caught by errorHandler.js and returned as 422 with field details.
function validate(schemas) {
  return (req, res, next) => {
    try {
      if (schemas.body) req.body = schemas.body.parse(req.body);
      if (schemas.query) req.query = schemas.query.parse(req.query);
      if (schemas.params) req.params = schemas.params.parse(req.params);
      next();
    } catch (err) {
      next(err);
    }
  };
}

module.exports = validate;
