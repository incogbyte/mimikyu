import test from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import net from 'node:net';

import { createRelay } from '../relay.mjs';

const TOKEN = 'test-token';

async function startRelay(t, options) {
    const relay = createRelay({ token: TOKEN, ...options });
    const address = await relay.listen();
    t.after(() => relay.close());
    return { relay, port: address.port };
}

function send(port, {
    path = '/',
    method = 'GET',
    headers = {},
    body = Buffer.alloc(0),
} = {}) {
    return new Promise((resolve, reject) => {
        const request = httpRequest({
            host: '127.0.0.1',
            port,
            path,
            method,
            headers: {
                'x-mimikyu-token': TOKEN,
                'x-mimikyu-scheme': 'https',
                'x-mimikyu-host': 'example.test',
                'x-mimikyu-port': '443',
                'content-length': body.length,
                ...headers,
            },
            agent: false,
        }, (response) => {
            const chunks = [];
            response.on('data', (chunk) => chunks.push(chunk));
            response.on('end', () => resolve({
                statusCode: response.statusCode,
                headers: response.headers,
                body: Buffer.concat(chunks),
            }));
        });
        request.on('error', reject);
        request.end(body);
    });
}

function upgrade(port, token = TOKEN) {
    return new Promise((resolve, reject) => {
        const socket = net.connect(port, '127.0.0.1', () => {
            socket.end([
                'GET /socket HTTP/1.1',
                'Host: 127.0.0.1',
                `x-mimikyu-token: ${token}`,
                'x-mimikyu-scheme: https',
                'x-mimikyu-host: example.test',
                'x-mimikyu-port: 443',
                'Connection: Upgrade',
                'Upgrade: websocket',
                'Sec-WebSocket-Version: 13',
                'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
                '',
                '',
            ].join('\r\n'));
        });
        let response = '';
        socket.setEncoding('utf8');
        socket.on('data', (chunk) => {
            response += chunk;
        });
        socket.on('end', () => resolve(response));
        socket.on('error', reject);
    });
}

test('impersonation relay preserves binary responses and strips internal/hop headers', async (t) => {
    const calls = [];
    const events = [];
    const responseBody = Buffer.from([0, 255, 1, 254]);
    const requestBody = Buffer.from([255, 0, 2, 3]);
    const impersonationTransport = {
        sessionActive: true,
        getTargets: () => ({ targets: ['chrome', 'chrome154'], categories: { generic: ['chrome'] } }),
        async executeImpersonatedRequest(options) {
            calls.push(options);
            return {
                statusCode: 201,
                headers: {
                    'set-cookie': ['one=1; HttpOnly', 'two=2; Secure'],
                    'content-type': 'application/octet-stream',
                    'content-length': responseBody.length,
                },
                body: responseBody,
            };
        },
    };
    const { port } = await startRelay(t, {
        impersonationTransport,
        onRequest: (event) => events.push(event),
    });
    const response = await send(port, {
        path: '/binary?private=value',
        method: 'POST',
        body: requestBody,
        headers: {
            connection: 'keep-alive, X-Connection-Token',
            'x-connection-token': 'remove',
            'keep-alive': 'timeout=5',
            'accept-encoding': 'gzip',
            'user-agent': 'custom-agent',
            'x-mimikyu-legacy-internal': 'remove-me',
            'x-test': 'preserved',
        },
    });
    assert.equal(response.statusCode, 201);
    assert.equal(response.body.equals(responseBody), true);
    assert.deepEqual(response.headers['set-cookie'], ['one=1; HttpOnly', 'two=2; Secure']);
    assert.equal(Number(response.headers['content-length']), responseBody.length);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://example.test:443/binary?private=value');
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].body.equals(requestBody), true);
    assert.deepEqual(calls[0].headers, { 'x-test': 'preserved' });
    assert.equal(calls[0].impersonateTarget, 'chrome');
    assert.equal(calls[0].timeoutSeconds, 30);
    assert.equal(calls[0].verifyTls, true);
    assert.equal(calls[0].followRedirects, true);
    assert.equal(calls[0].maxRedirects, 10);
    assert.equal(calls[0].autoUserAgent, true);
    assert.equal(events.length, 1);
    assert.equal(events[0].outcome, 'succeeded');
    assert.equal(events[0].statusCode, 201);
});

test('impersonation relay parses overrides and retains UA when automatic mode is off', async (t) => {
    const calls = [];
    const impersonationTransport = {
        sessionActive: true,
        getTargets: () => ({ targets: [], categories: {} }),
        async executeImpersonatedRequest(options) {
            calls.push(options);
            return { statusCode: 204, headers: {}, body: Buffer.alloc(0) };
        },
    };
    const { port } = await startRelay(t, {
        impersonationTransport,
    });
    const response = await send(port, {
        headers: {
            'user-agent': 'explicit-agent',
            'x-mimikyu-impersonate-target': 'firefox160',
            'x-mimikyu-timeout-seconds': '12.5',
            'x-mimikyu-verify-tls': 'false',
            'x-mimikyu-follow-redirects': 'false',
            'x-mimikyu-max-redirects': '2',
            'x-mimikyu-auto-user-agent': 'false',
        },
    });
    assert.equal(response.statusCode, 204);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].impersonateTarget, 'firefox160');
    assert.equal(calls[0].timeoutSeconds, 12.5);
    assert.equal(calls[0].verifyTls, false);
    assert.equal(calls[0].followRedirects, false);
    assert.equal(calls[0].maxRedirects, 2);
    assert.equal(calls[0].autoUserAgent, false);
    assert.equal(calls[0].headers['user-agent'], 'explicit-agent');
    for (const name of Object.keys(calls[0].headers)) {
        assert.equal(name.startsWith('x-mimikyu-'), false);
    }
});

test('impersonation relay rejects invalid options without executing', async (t) => {
    let executions = 0;
    const events = [];
    const { port } = await startRelay(t, {
        impersonationTransport: {
            sessionActive: true,
            getTargets: () => ({ targets: [], categories: {} }),
            async executeImpersonatedRequest() {
                executions += 1;
                return { statusCode: 200, headers: {}, body: Buffer.alloc(0) };
            },
        },
        onRequest: (event) => events.push(event),
    });
    const invalidHeaders = [
        { 'x-mimikyu-impersonate-target': 'INVALID!' },
        { 'x-mimikyu-timeout-seconds': '0' },
        { 'x-mimikyu-timeout-seconds': 'NaN' },
        { 'x-mimikyu-verify-tls': 'no' },
        { 'x-mimikyu-follow-redirects': '1' },
        { 'x-mimikyu-max-redirects': '-1' },
        { 'x-mimikyu-max-redirects': '1.5' },
        { 'x-mimikyu-auto-user-agent': 'yes' },
    ];
    for (const headers of invalidHeaders) {
        const response = await send(port, { headers });
        assert.equal(response.statusCode, 400);
        assert.equal(response.body.toString().includes('example.test'), false);
    }
    assert.equal(executions, 0);
    assert.equal(events.length, invalidHeaders.length);
    assert.ok(events.every((event) => event.outcome === 'failed'));
});

test('impersonation health and targets are local and WebSocket fails closed', async (t) => {
    const { port } = await startRelay(t, {
        impersonationTransport: {
            sessionActive: true,
            getTargets: () => ({
                targets: ['chrome', 'chrome154', 'firefox160'],
                categories: { generic: ['chrome'], firefox: ['firefox160'] },
            }),
            async executeImpersonatedRequest() {
                throw new Error('not used');
            },
        },
    });
    const health = await send(port, {
        path: '/health',
        headers: { 'x-mimikyu-token': 'wrong' },
    });
    assert.equal(health.statusCode, 200);
    assert.deepEqual(JSON.parse(health.body.toString()), {
        engine: 'impersonation',
        impersonation: 'ready',
        session_active: true,
    });
    const targets = await send(port, {
        path: '/targets',
        headers: { 'x-mimikyu-token': 'wrong' },
    });
    assert.equal(targets.statusCode, 200);
    assert.deepEqual(JSON.parse(targets.body.toString()), {
        targets: ['chrome', 'chrome154', 'firefox160'],
        categories: { generic: ['chrome'], firefox: ['firefox160'] },
    });
    const response = await upgrade(port);
    assert.match(response, /^HTTP\/1\.1 501 Not Implemented/u);
});

test('relay fails closed for authentication, readiness, and routing rejection', async (t) => {
    let executions = 0;
    const impersonationTransport = {
        sessionActive: true,
        getTargets: () => ({ targets: [], categories: {} }),
        async executeImpersonatedRequest() {
            executions += 1;
            return { statusCode: 200, headers: {}, body: Buffer.alloc(0) };
        },
    };
    const { port } = await startRelay(t, { impersonationTransport });

    const unauthenticated = await send(port, {
        headers: { 'x-mimikyu-token': 'wrong' },
    });
    assert.equal(unauthenticated.statusCode, 403);

    const rejected = await send(port, {
        headers: { 'x-mimikyu-reject': 'true' },
    });
    assert.equal(rejected.statusCode, 503);
    assert.match(rejected.body.toString(), /direct fallback is disabled/u);

    const upgradeResponse = await upgrade(port, 'wrong');
    assert.match(upgradeResponse, /^HTTP\/1\.1 403 Forbidden/u);
    assert.equal(executions, 0);

    impersonationTransport.sessionActive = false;
    const health = await send(port, { path: '/health' });
    assert.equal(health.statusCode, 503);
    assert.deepEqual(JSON.parse(health.body.toString()), {
        engine: 'impersonation',
        impersonation: 'unavailable',
        session_active: false,
    });
    const unavailable = await send(port);
    assert.equal(unavailable.statusCode, 503);
    assert.match(unavailable.body.toString(), /impersonation transport is not ready/u);
    assert.equal(executions, 0);
});
