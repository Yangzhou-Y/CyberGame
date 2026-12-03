import {createServer} from 'node:net';
import {createSocket} from 'node:dgram';
import {once} from 'node:events';

async function listen(address, version) {
  const tcp = createServer(socket=>socket.resume());
  const udp = createSocket('udp'+version);
  await Promise.all([
    once(tcp.listen(0,address),'listening'),
    once(udp.bind(0,address),'listening'),
  ]);
  return tcp.address().port;
}

const ports = await Promise.all([listen('127.0.0.1',4),listen('::1',6)]);
console.log(JSON.stringify({ports,pid:process.pid}));
