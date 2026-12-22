// Preloaded with `node -r`: the server listens on 127.0.0.1 only (the checker's own servers).
const http = require('http')
const orig = http.Server.prototype.listen
http.Server.prototype.listen = function (port, cb) { return orig.call(this, port, '127.0.0.1', cb) }
