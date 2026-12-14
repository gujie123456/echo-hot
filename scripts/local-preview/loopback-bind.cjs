'use strict';
const net = require('node:net');
const originalListen = net.Server.prototype.listen;
function onlyLoopback(host) {
  if (host === undefined || host === null || host === '' || host === '0.0.0.0') return '127.0.0.1';
  if (host === '::') return '::1';
  if (host === 'localhost' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host)) return host;
  throw new Error('Acceptance fixtures may listen only on loopback');
}
net.Server.prototype.listen = function (...args) {
  if (typeof args[0] === 'object' && args[0] !== null && 'port' in args[0]) {
    args[0] = {...args[0], host: onlyLoopback(args[0].host)};
  } else if (typeof args[0] === 'number' || (typeof args[0] === 'string' && /^\d+$/.test(args[0]))) {
    if (typeof args[1] === 'string') args[1] = onlyLoopback(args[1]);
    else args.splice(1, 0, onlyLoopback());
  }
  return originalListen.apply(this, args);
};
