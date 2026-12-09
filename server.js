// ============================================================
// server.js  —  SMR (Student Mark Recognition) static web server
// Run:   node server.js
// Open:  http://localhost:5000/
// ============================================================

'use strict';

var http = require('http');
var fs = require('fs');
var path = require('path');
var zlib = require('zlib');
var url = require('url');

var PORT = parseInt(process.env.PORT, 10) || 5000;
var HOST = process.env.HOST || '0.0.0.0';
// If a "public" folder exists next to server.js, serve everything from it.
// Otherwise serve from the same folder as server.js.
var PUBLIC_DIR = path.join(__dirname, 'public');
var ROOT = fs.existsSync(PUBLIC_DIR) ? PUBLIC_DIR : __dirname;

var MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.mjs':  'application/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt':  'text/plain; charset=utf-8',
  '.csv':  'text/csv; charset=utf-8',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif':  'image/gif',
  '.svg':  'image/svg+xml',
  '.webp': 'image/webp',
  '.ico':  'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf':  'font/ttf',
  '.map':  'application/json; charset=utf-8'
};

var COMPRESSIBLE = { '.html': 1, '.js': 1, '.mjs': 1, '.css': 1, '.json': 1, '.txt': 1, '.csv': 1, '.svg': 1 };

var LEGACY_ROUTES = {
  '/login.html':    '/#login',
  '/register.html': '/#register',
  '/admin.html':    '/#admin',
  '/teacher.html':  '/#teacher',
  '/student.html':  '/#student'
};

var BLOCKED_NAMES = ['server.js', 'package.json', 'package-lock.json', '.env', '.gitignore'];

function log(req, status) {
  console.log(new Date().toISOString() + '  ' + status + '  ' + req.method + ' ' + req.url);
}

function send(res, status, body, headers) {
  var h = headers || {};
  h['Content-Type'] = h['Content-Type'] || 'text/plain; charset=utf-8';
  res.writeHead(status, h);
  res.end(body);
}

function securityHeaders(extra) {
  var h = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()'
  };
  for (var k in extra) h[k] = extra[k];
  return h;
}

function safeResolve(urlPath) {
  var decoded;
  try { decoded = decodeURIComponent(urlPath); }
  catch (e) { return null; }
  if (decoded.indexOf('\0') !== -1) return null;
  var full = path.normalize(path.join(ROOT, decoded));
  if (full !== ROOT && full.indexOf(ROOT + path.sep) !== 0) return null;
  return full;
}

function isBlocked(fullPath) {
  var rel = path.relative(ROOT, fullPath);
  var parts = rel.split(path.sep);
  for (var i = 0; i < parts.length; i++) {
    if (parts[i].charAt(0) === '.' && parts[i] !== '.well-known') return true;
    if (parts[i] === 'node_modules') return true;
  }
  return BLOCKED_NAMES.indexOf(path.basename(fullPath).toLowerCase()) !== -1;
}

function serveFile(req, res, fullPath, stat) {
  var ext = path.extname(fullPath).toLowerCase();
  var type = MIME[ext];
  if (!type) { send(res, 403, 'Forbidden file type', securityHeaders({})); log(req, 403); return; }

  var etag = '"' + stat.size + '-' + Math.floor(stat.mtimeMs) + '"';
  var headers = securityHeaders({
    'Content-Type': type,
    'ETag': etag,
    'Last-Modified': stat.mtime.toUTCString(),
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600'
  });

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    res.end();
    log(req, 304);
    return;
  }

  var acceptsGzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  var stream = fs.createReadStream(fullPath);
  stream.on('error', function () {
    if (!res.headersSent) send(res, 500, 'Server error', securityHeaders({}));
    else res.end();
  });

  if (req.method === 'HEAD') {
    res.writeHead(200, headers);
    res.end();
    stream.destroy();
    log(req, 200);
    return;
  }

  if (acceptsGzip && COMPRESSIBLE[ext]) {
    headers['Content-Encoding'] = 'gzip';
    headers['Vary'] = 'Accept-Encoding';
    res.writeHead(200, headers);
    stream.pipe(zlib.createGzip()).pipe(res);
  } else {
    headers['Content-Length'] = stat.size;
    res.writeHead(200, headers);
    stream.pipe(res);
  }
  log(req, 200);
}

function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send(res, 405, 'Method Not Allowed', securityHeaders({ 'Allow': 'GET, HEAD' }));
    log(req, 405);
    return;
  }

  var parsed = url.parse(req.url);
  var pathname = parsed.pathname || '/';

  if (pathname === '/health') {
    send(res, 200, JSON.stringify({ ok: true, app: 'SMR', time: new Date().toISOString() }),
      securityHeaders({ 'Content-Type': 'application/json; charset=utf-8' }));
    log(req, 200);
    return;
  }

  if (LEGACY_ROUTES[pathname]) {
    res.writeHead(302, { 'Location': LEGACY_ROUTES[pathname] });
    res.end();
    log(req, 302);
    return;
  }

  if (pathname === '/') pathname = '/index.html';

  var fullPath = safeResolve(pathname);
  if (!fullPath || isBlocked(fullPath)) {
    send(res, 404, 'Not found', securityHeaders({}));
    log(req, 404);
    return;
  }

  fs.stat(fullPath, function (err, stat) {
    if (!err && stat.isDirectory()) {
      fullPath = path.join(fullPath, 'index.html');
      fs.stat(fullPath, function (err2, stat2) {
        if (err2 || !stat2.isFile()) { notFound(req, res); return; }
        serveFile(req, res, fullPath, stat2);
      });
      return;
    }
    if (err || !stat.isFile()) { notFound(req, res); return; }
    serveFile(req, res, fullPath, stat);
  });
}

function notFound(req, res) {
  var ext = path.extname(url.parse(req.url).pathname || '');
  if (ext && ext !== '.html') {
    send(res, 404, 'Not found', securityHeaders({}));
    log(req, 404);
    return;
  }
  var indexPath = path.join(ROOT, 'index.html');
  fs.stat(indexPath, function (err, stat) {
    if (err) {
      send(res, 500, 'index.html is missing. Put index.html next to server.js.', securityHeaders({}));
      log(req, 500);
      return;
    }
    serveFile(req, res, indexPath, stat);
  });
}

var server = http.createServer(function (req, res) {
  try { handler(req, res); }
  catch (e) {
    console.error('Unhandled error:', e);
    if (!res.headersSent) send(res, 500, 'Server error', securityHeaders({}));
    else res.end();
  }
});

server.listen(PORT, HOST, function () {
  console.log('==============================================');
  console.log(' SMR server running');
  console.log(' Local:   http://localhost:' + PORT + '/');
  console.log(' Routes:  /#login  /#register  /#admin  /#teacher  /#student');
  if (!fs.existsSync(path.join(ROOT, 'index.html'))) {
    console.log(' WARNING: index.html not found in ' + ROOT);
  }
  console.log('==============================================');
});

server.on('error', function (err) {
  if (err.code === 'EADDRINUSE') console.error('Port ' + PORT + ' is already in use. Try: PORT=3001 node server.js');
  else console.error('Server error:', err);
  process.exit(1);
});

process.on('SIGINT', function () { server.close(function () { process.exit(0); }); });
process.on('SIGTERM', function () { server.close(function () { process.exit(0); }); });