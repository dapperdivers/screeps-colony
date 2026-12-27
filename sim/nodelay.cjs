// The Screeps server's processes talk over local TCP in many small messages.
// Without this, Nagle's algorithm holds each one back and a tick takes ~250 ms.
// Loaded with `node -r`, which the forked server processes inherit.
const net = require('net');
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  this.setNoDelay(true);
  return connect.apply(this, args);
};
const createServer = net.createServer;
net.createServer = function (...args) {
  return createServer.apply(this, args).on('connection', (socket) => socket.setNoDelay(true));
};
