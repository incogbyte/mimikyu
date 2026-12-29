import test from 'node:test';
import assert from 'node:assert/strict';

import {
    closeImpersonationTransport,
    createImpersonationTransport,
    executeImpersonatedRequest,
    initializeImpersonationTransport,
    sanitizeImpersonationRequestHeaders,
} from '../impersonation-transport.mjs';

const NATIVE_TARGETS = [
    { browser: 'Chrome', os: 'macOS', target_name: 'chrome154' },
    { browser: 'Chrome', os: 'Android', target_name: 'chrome131_android' },
    { browser: 'Firefox', os: 'Windows', target_name: 'firefox160' },
    { browser: 'Safari', os: 'macOS', target_name: 'safari270' },
    { browser: 'Safari', os: 'iOS', target_name: 'safari270_ios' },
    { browser: 'Edge', os: 'Windows', target_name: 'edge101' },
    { browser: 'Tor', os: 'macOS', target_name: 'tor145' },
];

function fakeImpers({ impersonate = true } = {}) {
    const state = {
        requests: [],
        sessionOptions: [],
        closeCount: 0,
        resolveCount: 0,
        checkCount: 0,
        handler: async () => ({
            statusCode: 200,
            headers: { 'content-type': 'application/octet-stream' },
            content: Buffer.from('ok'),
        }),
    };
    class Session {
        constructor(options) {
            state.sessionOptions.push(options);
        }

        async request(method, url, options) {
            state.requests.push({ method, url, options });
            return state.handler(method, url, options);
        }

        async close() {
            state.closeCount += 1;
        }
    }
    const module = {
        Session,
        NATIVE_IMPERSONATE_TARGETS: NATIVE_TARGETS,
        async resolveLibrary() {
            state.resolveCount += 1;
            return { path: '/not/logged/native-library', isImpersonate: impersonate };
        },
        async isUsingImpersonate() {
            state.checkCount += 1;
            return impersonate;
        },
    };
    return { state, loadImpers: async () => module };
}

async function createFakeTransport(options) {
    const fake = fakeImpers(options);
    const transport = await createImpersonationTransport({ loadImpers: fake.loadImpers });
    return { fake, transport };
}

test('initializes only native impersonate, creates a pool, and lists real targets', async () => {
    const { fake, transport } = await createFakeTransport();
    assert.equal(fake.state.resolveCount, 1);
    assert.equal(fake.state.checkCount, 1);
    assert.deepEqual(fake.state.sessionOptions, [{ maxConnections: 32, maxHostConnections: 8 }]);
    assert.equal(transport.sessionActive, true);
    const catalog = transport.getTargets();
    assert.ok(catalog.targets.includes('chrome'));
    assert.ok(catalog.targets.includes('chrome154'));
    assert.ok(catalog.categories.chrome_android.includes('chrome131_android'));
    assert.ok(catalog.categories.safari_ios.includes('safari270_ios'));
    await transport.close();
    await transport.close();
    assert.equal(fake.state.closeCount, 1);
    assert.equal(transport.sessionActive, false);
});

test('refuses ordinary libcurl before constructing a session', async () => {
    const fake = fakeImpers({ impersonate: false });
    await assert.rejects(
        createImpersonationTransport({ loadImpers: fake.loadImpers }),
        /Native curl-impersonate library is required/,
    );
    assert.equal(fake.state.sessionOptions.length, 0);
    assert.equal(fake.state.requests.length, 0);
});

test('filters request headers, preserves bytes and duplicate response headers', async () => {
    const { fake, transport } = await createFakeTransport();
    const requestBody = Buffer.from([0, 1, 2, 255]);
    const responseBody = Buffer.from([255, 0, 254, 3]);
    fake.state.handler = async () => ({
        status: 201,
        headers: {
            entries: () => [
                ['Set-Cookie', 'first=1; HttpOnly'],
                ['Set-Cookie', 'second=2; Secure'],
                ['X-Duplicate', 'one'],
                ['X-Duplicate', 'two'],
                ['Content-Encoding', 'gzip'],
                ['Transfer-Encoding', 'chunked'],
                ['Connection', 'close'],
                ['Content-Length', '999'],
            ][Symbol.iterator](),
        },
        content: responseBody,
    });
    const result = await transport.executeImpersonatedRequest({
        method: 'post',
        url: 'https://example.test/path?secret=query',
        headers: {
            Host: 'attacker.invalid',
            'Content-Length': '999',
            'Accept-Encoding': 'gzip',
            Connection: 'keep-alive, X-Connection-Token',
            'X-Connection-Token': 'remove-me',
            'Keep-Alive': 'timeout=5',
            TE: 'trailers',
            'Transfer-Encoding': 'chunked',
            Upgrade: 'h2c',
            'User-Agent': 'custom-agent',
            'X-Mimikyu-Token': 'secret',
            'X-Mimikyu-Impersonate-Target': 'firefox',
            'X-Test': 'preserved',
        },
        body: requestBody,
        impersonateTarget: 'chrome',
    });
    assert.equal(fake.state.requests.length, 1);
    const request = fake.state.requests[0];
    assert.equal(request.method, 'POST');
    assert.deepEqual(request.options.headers, { 'X-Test': 'preserved' });
    assert.equal(request.options.content, requestBody);
    assert.equal(request.options.impersonate, 'chrome154');
    assert.equal(request.options.timeout, 30);
    assert.equal(request.options.verify, true);
    assert.equal(request.options.allowRedirects, true);
    assert.equal(request.options.maxRedirects, 10);
    assert.equal(request.options.defaultHeaders, true);
    assert.equal(result.statusCode, 201);
    assert.equal(result.body, responseBody);
    assert.deepEqual(result.headers['set-cookie'], ['first=1; HttpOnly', 'second=2; Secure']);
    assert.deepEqual(result.headers['x-duplicate'], ['one', 'two']);
    assert.equal(result.headers['content-length'], responseBody.length);
    assert.equal(result.headers['content-encoding'], undefined);
    assert.equal(result.headers['transfer-encoding'], undefined);
    assert.equal(result.headers.connection, undefined);
    await transport.close();
});

test('preserves an explicit User-Agent and applies request overrides', async () => {
    const { fake, transport } = await createFakeTransport();
    await transport.executeImpersonatedRequest({
        url: 'https://example.test/',
        headers: { 'User-Agent': 'explicit-agent' },
        impersonateTarget: 'firefox160',
        timeoutSeconds: 4.5,
        verifyTls: false,
        followRedirects: false,
        maxRedirects: 0,
        autoUserAgent: false,
    });
    const { options } = fake.state.requests[0];
    assert.deepEqual(options.headers, { 'User-Agent': 'explicit-agent' });
    assert.equal(options.content, undefined, 'empty GET must not use POSTFIELDS');
    assert.equal(options.impersonate, 'firefox160');
    assert.equal(options.timeout, 4.5);
    assert.equal(options.verify, false);
    assert.equal(options.allowRedirects, false);
    assert.equal(options.maxRedirects, 0);
    await transport.close();
});

test('validates settings without sending a request', async () => {
    const { fake, transport } = await createFakeTransport();
    const invalidRequests = [
        [{ impersonateTarget: 'not-a-target' }, 400],
        [{ impersonateTarget: 'unknown' }, 400],
        [{ timeoutSeconds: 0 }, 400],
        [{ timeoutSeconds: Number.POSITIVE_INFINITY }, 400],
        [{ maxRedirects: -1 }, 400],
        [{ maxRedirects: 1.5 }, 400],
        [{ verifyTls: 'false' }, 400],
        [{ followRedirects: 'true' }, 400],
        [{ autoUserAgent: 'true' }, 400],
    ];
    for (const [override, statusCode] of invalidRequests) {
        await assert.rejects(
            transport.executeImpersonatedRequest({ url: 'https://example.test/', ...override }),
            (error) => error.statusCode === statusCode,
        );
    }
    assert.equal(fake.state.requests.length, 0);
    await transport.close();
});

test('maps timeout and transport errors to safe public messages', async (t) => {
    await t.test('timeout', async () => {
        const { fake, transport } = await createFakeTransport();
        fake.state.handler = async () => {
            throw Object.assign(new Error('https://example.test/?token=secret'), { name: 'Timeout' });
        };
        await assert.rejects(
            transport.executeImpersonatedRequest({ url: 'https://example.test/?token=secret' }),
            (error) => error.statusCode === 504
                && error.message === 'Impersonated request timed out'
                && !error.message.includes('secret'),
        );
        assert.equal(fake.state.requests.length, 1);
        await transport.close();
    });
    await t.test('other errors', async () => {
        const { fake, transport } = await createFakeTransport();
        fake.state.handler = async () => {
            throw new Error('request to https://example.test/?token=secret failed');
        };
        await assert.rejects(
            transport.executeImpersonatedRequest({ url: 'https://example.test/?token=secret' }),
            (error) => error.statusCode === 502
                && error.message === 'Impersonated request failed'
                && !error.message.includes('secret'),
        );
        assert.equal(fake.state.requests.length, 1);
        await transport.close();
    });
});

test('provides an initialized global asynchronous session API', async () => {
    const fake = fakeImpers();
    const first = await initializeImpersonationTransport({ loadImpers: fake.loadImpers });
    const second = await initializeImpersonationTransport({ loadImpers: fake.loadImpers });
    assert.equal(first, second);
    assert.equal(fake.state.sessionOptions.length, 1);
    await executeImpersonatedRequest({ url: 'https://example.test/' });
    assert.equal(fake.state.requests.length, 1);
    await closeImpersonationTransport();
    assert.equal(fake.state.closeCount, 1);
    await assert.rejects(
        executeImpersonatedRequest({ url: 'https://example.test/' }),
        (error) => error.statusCode === 503,
    );
});

test('header sanitizer switches only User-Agent handling with auto mode', () => {
    const headers = { 'User-Agent': 'agent', Accept: 'application/json', Host: 'example.test' };
    assert.deepEqual(sanitizeImpersonationRequestHeaders(headers, true), {
        Accept: 'application/json',
    });
    assert.deepEqual(sanitizeImpersonationRequestHeaders(headers, false), {
        'User-Agent': 'agent',
        Accept: 'application/json',
    });
});
