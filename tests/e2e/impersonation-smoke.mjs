import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, request } from 'node:http';

const token = 'mimikyu-impersonation-e2e-token';
let requestCount = 0;

const origin = createServer(async (incoming, outgoing) => {
    requestCount += 1;
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const url = new URL(incoming.url || '/', 'http://127.0.0.1');

    if (url.pathname === '/binary') {
        outgoing.writeHead(200, { 'content-type': 'application/octet-stream' });
        outgoing.end(Buffer.from([0, 1, 2, 255]));
        return;
    }
    if (url.pathname === '/redirect') {
        outgoing.writeHead(302, { location: '/echo' });
        outgoing.end();
        return;
    }
    if (url.pathname === '/echo') {
        outgoing.writeHead(200, {
            'content-type': 'application/json',
            'set-cookie': ['first=one; Path=/', 'second=two; Path=/'],
        });
        outgoing.end(JSON.stringify({
            method: incoming.method,
            bodyBase64: body.toString('base64'),
            headers: incoming.headers,
            rawHeaders: incoming.rawHeaders,
        }));
        return;
    }
    outgoing.writeHead(404);
    outgoing.end();
});

function listen(server) {
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve(server.address()));
    });
}

function close(server) {
    return new Promise((resolve) => server.close(() => resolve()));
}

function callAgent(port, { method = 'GET', path = '/echo', headers = {}, body = Buffer.alloc(0), originPort }) {
    return new Promise((resolve, reject) => {
        const outgoing = request({
            host: '127.0.0.1',
            port,
            method,
            path,
            headers: {
                'X-Mimikyu-Token': token,
                'X-Mimikyu-Scheme': 'http',
                'X-Mimikyu-Host': '127.0.0.1',
                'X-Mimikyu-Port': String(originPort),
                'X-Mimikyu-Trace': `impersonation-e2e-${Math.random().toString(36).slice(2)}`,
                'X-Mimikyu-Max-Body-Bytes': String(8 * 1024 * 1024),
                'X-Mimikyu-Impersonate-Target': 'chrome',
                'X-Mimikyu-Timeout-Seconds': '30',
                'X-Mimikyu-Verify-Tls': 'true',
                'X-Mimikyu-Follow-Redirects': 'false',
                'X-Mimikyu-Max-Redirects': '10',
                'X-Mimikyu-Auto-User-Agent': 'false',
                ...headers,
            },
        }, (incoming) => {
            const chunks = [];
            incoming.on('data', (chunk) => chunks.push(chunk));
            incoming.on('end', () => resolve({
                status: incoming.statusCode,
                headers: incoming.headers,
                body: Buffer.concat(chunks),
            }));
        });
        outgoing.on('error', reject);
        outgoing.end(body);
    });
}

function getJson(port, path) {
    return new Promise((resolve, reject) => {
        const outgoing = request({ host: '127.0.0.1', port, path }, (incoming) => {
            const chunks = [];
            incoming.on('data', (chunk) => chunks.push(chunk));
            incoming.on('end', () => {
                try {
                    resolve({ status: incoming.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
                } catch (error) {
                    reject(error);
                }
            });
        });
        outgoing.on('error', reject);
        outgoing.end();
    });
}

function startAgent() {
    const agentEntrypoint = process.env.MIMIKYU_E2E_AGENT_PATH || 'agent/server.mjs';
    const child = spawn(process.execPath, [agentEntrypoint], {
        cwd: process.env.MIMIKYU_E2E_AGENT_CWD || process.cwd(),
        env: {
            ...process.env,
            MIMIKYU_AGENT_HOST: '127.0.0.1',
            MIMIKYU_AGENT_PORT: '0',
            MIMIKYU_TOKEN: token,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stderr.on('data', (chunk) => {
        stderr += String(chunk);
    });
    const ready = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`Impersonation agent startup timed out: ${stderr}`)), 90_000);
        child.stdout.on('data', (chunk) => {
            stdout += String(chunk);
            const lines = stdout.split('\n');
            stdout = lines.pop() || '';
            for (const line of lines) {
                if (line.trim() === '') continue;
                const event = JSON.parse(line);
                if (event.event === 'ready') {
                    clearTimeout(timeout);
                    resolve(event);
                }
            }
        });
        child.once('error', (error) => {
            clearTimeout(timeout);
            reject(error);
        });
        child.once('exit', (code) => {
            if (code !== 0 && code !== null) {
                clearTimeout(timeout);
                reject(new Error(`Impersonation agent exited with ${code}: ${stderr}`));
            }
        });
    });
    return { child, ready };
}

const originAddress = await listen(origin);
const { child, ready } = startAgent();
let agent;
try {
    agent = await ready;
    const health = await getJson(agent.port, '/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.engine, 'impersonation');

    const targets = await getJson(agent.port, '/targets');
    assert.equal(targets.status, 200);
    assert(targets.body.targets.includes('chrome136'));

    const binaryBody = Buffer.from([0, 1, 2, 255]);
    const before = requestCount;
    const echo = await callAgent(agent.port, {
        method: 'POST',
        path: '/echo?value=1',
        originPort: originAddress.port,
        headers: {
            'Content-Type': 'application/octet-stream',
            'User-Agent': 'Original-Mimikyu-Test',
            'X-Test': 'preserved',
        },
        body: binaryBody,
    });
    assert.equal(echo.status, 200, echo.body.toString('utf8'));
    assert.equal(requestCount - before, 1, 'request must be sent exactly once');
    assert.equal(echo.headers['set-cookie'].length, 2);
    const payload = JSON.parse(echo.body.toString('utf8'));
    assert.equal(payload.method, 'POST');
    assert.equal(payload.bodyBase64, binaryBody.toString('base64'));
    assert.equal(payload.headers['user-agent'], 'Original-Mimikyu-Test');
    assert.equal(payload.headers['x-test'], 'preserved');
    assert.equal(payload.headers['x-mimikyu-token'], undefined);
    assert.equal(payload.headers['x-mimikyu-impersonate-target'], undefined);
    assert(payload.rawHeaders.every((value) => !String(value).toLowerCase().startsWith('x-mimikyu-')));

    const automaticUserAgent = await callAgent(agent.port, {
        originPort: originAddress.port,
        headers: {
            'User-Agent': 'Original-Mimikyu-Test',
            'X-Mimikyu-Auto-User-Agent': 'true',
        },
    });
    const automaticPayload = JSON.parse(automaticUserAgent.body.toString('utf8'));
    assert.equal(automaticPayload.method, 'GET', 'empty GET must not be changed to POST by libcurl');
    assert.notEqual(automaticPayload.headers['user-agent'], 'Original-Mimikyu-Test');
    assert.match(automaticPayload.headers['user-agent'], /Mozilla/u);

    const redirect = await callAgent(agent.port, {
        path: '/redirect',
        originPort: originAddress.port,
        headers: { 'X-Mimikyu-Follow-Redirects': 'true' },
    });
    assert.equal(redirect.status, 200);

    const binary = await callAgent(agent.port, {
        path: '/binary',
        originPort: originAddress.port,
    });
    assert.equal(binary.status, 200);
    assert.deepEqual(binary.body, Buffer.from([0, 1, 2, 255]));
    assert.equal(binary.headers['content-length'], '4');

    process.stdout.write('Mimikyu impersonation E2E smoke passed\n');
} finally {
    if (agent !== undefined) {
        child.kill('SIGTERM');
        await new Promise((resolve) => {
            const timeout = setTimeout(resolve, 5_000);
            child.once('exit', () => {
                clearTimeout(timeout);
                resolve();
            });
        });
    } else {
        child.kill('SIGKILL');
    }
    await close(origin);
}
