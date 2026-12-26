'use strict';

// 仅接受本机客户端和同源请求。本机进程之间仍需相互信任。
function localRequest(req) {
  const {host, origin, 'sec-fetch-site': site} = req.headers;
  const port = req.socket.localPort;
  return (host === '127.0.0.1:' + port || host === 'localhost:' + port)
    && (origin === undefined || origin === 'http://' + host)
    && (site === undefined || site === 'same-origin' || site === 'none');
}

module.exports = localRequest;
