import {
    closeImpersonationTransport,
    initializeImpersonationTransport,
} from './impersonation-transport.mjs';

try {
    await initializeImpersonationTransport();
    await closeImpersonationTransport();
    process.stdout.write(`${JSON.stringify({ event: 'setup', state: 'ready' })}\n`);
} catch {
    await closeImpersonationTransport().catch(() => {});
    process.stderr.write('Mimikyu setup failed: native curl-impersonate is unavailable\n');
    process.exitCode = 1;
}
