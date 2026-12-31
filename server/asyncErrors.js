// Express 4 ignores the promise an async handler returns, so a rejection (for
// example, PostgreSQL being down) would end the process. Send it to the error
// handler instead. Express 5 does this itself; remove this file after upgrading.
import { createRequire } from "node:module";

const Layer = createRequire(import.meta.url)("express/lib/router/layer.js");

Layer.prototype.handle_request = function handle(req, res, next) {
  const fn = this.handle;
  if (fn.length > 3) return next(); // an error handler
  try {
    fn(req, res, next)?.catch?.((err) => next(err ?? new Error("rejected")));
  } catch (err) {
    next(err);
  }
};
