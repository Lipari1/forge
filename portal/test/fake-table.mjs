// Stands in for a Forge process: it prints the lines the portal reads, and answers with what the portal passed on
import { createHash } from 'node:crypto';
import http from 'node:http';

const server = http.createServer((req, res) => {
  res.setHeader('set-cookie', 'forge_token=leak');
  res.end(JSON.stringify({ table: process.argv[3], url: req.url, headers: req.headers }));
});
server.on('upgrade', (req, socket) => {
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  console.log("[INFO ] WebHub: A browser has taken the host's seat.");
  socket.on('error', () => {});
});
server.listen(Number(process.argv[2]), '127.0.0.1', () => console.log('Forge web UI: http://localhost:1/?token=abc123'));
