import { randomBytes } from 'node:crypto';

import {
    closeImpersonationTransport,
    initializeImpersonationTransport,
} from './impersonation-transport.mjs';
import { createRelay } from './relay.mjs';

const VERSION = '0.1.0';
const host = process.env.MIMIKYU_AGENT_HOST || '127.0.0.1';
const port = Number(process.env.MIMIKYU_AGENT_PORT || 0);
const token = process.env.MIMIKYU_TOKEN || randomBytes(32).toString('hex');
let impersonationTransport;
let relay;
let shuttingDown = false;

function writeEvent(event) {
    process.stdout.write(`${JSON.stringify(event)}\n`);
}

async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    writeEvent({ event: 'shutdown', signal });
    await relay?.close().catch(() => {});
    await closeImpersonationTransport().catch(() => {});
    process.exit(0);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => void shutdown(signal));
}

async function main() {
    try {
        impersonationTransport = await initializeImpersonationTransport();
        writeEvent({ event: 'impersonation', state: 'ready' });
    } catch {
        writeEvent({
            event: 'impersonation',
            state: 'unavailable',
            error: 'Native curl-impersonate initialization failed',
        });
        process.exitCode = 1;
        return;
    }

    relay = createRelay({
        token,
        impersonationTransport,
        host,
        port,
        isReady: () => impersonationTransport.sessionActive,
        onRequest: (event) => writeEvent({ event: 'request', ...event }),
    });
    const address = await relay.listen();
    writeEvent({
        event: 'ready',
        port: address.port,
        version: VERSION,
        token,
    });
}

try {
    await main();
} catch {
    writeEvent({ event: 'agent', state: 'unavailable', error: 'Agent initialization failed' });
    await relay?.close().catch(() => {});
    await closeImpersonationTransport().catch(() => {});
    process.exitCode = 1;
}
