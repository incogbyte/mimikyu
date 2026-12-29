import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { init } from '../../packages/backend/dist/index.js';

const missingNode = process.argv.includes('--missing-node');
const registry = new Map();
const settingsPath = await mkdtemp(path.join(tmpdir(), 'mimikyu-backend-startup-'));

process.env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
delete process.env.NVM_BIN;
delete process.env.npm_node_execpath;
process.env.MIMIKYU_AGENT_NODE = missingNode ? '/definitely/not/node' : '';

const sdk = {
    meta: {
        id: () => 'mimikyu-backend',
        path: () => settingsPath,
        assetsPath: () => path.resolve('agent'),
    },
    api: {
        register: (name, fn) => registry.set(name, fn),
        send: () => {},
    },
    events: {
        onUpstream: () => {},
        onInterceptResponse: () => {},
    },
    graphql: {
        execute: async () => ({ data: { upstreamPlugins: [] } }),
    },
    net: {},
    console: {
        log: () => {},
        error: (message) => process.stderr.write(`${message}\n`),
    },
};

try {
    await init(sdk);
    const settings = registry.get('getSettings')();
    const status = registry.get('getStatus')();
    assert.equal(settings.kind, 'Ok');
    assert.equal(status.kind, 'Ok');

    if (missingNode) {
        assert.equal(status.value.state, 'error');
        assert.match(status.value.error, /Node\.js 20\+ was not found/u);
    } else {
        assert.equal(status.value.state, 'running', status.value.error);
        assert.equal(status.value.impersonation, 'ready', status.value.error);
        const stopped = await registry.get('stopTransport')();
        assert.equal(stopped.kind, 'Ok');
    }

    process.stdout.write(`Mimikyu backend startup smoke passed${missingNode ? ' (missing Node)' : ''}\n`);
} finally {
    if (!missingNode && registry.has('stopTransport')) {
        await registry.get('stopTransport')().catch(() => {});
    }
    await rm(settingsPath, { recursive: true, force: true });
}
