import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

import {
    DEFAULT_IMPERSONATION_OPTIONS,
    sanitizeImpersonationRequestHeaders,
} from './impersonation-options.mjs';

const TOKEN_HEADER = 'x-mimikyu-token';
const SCHEME_HEADER = 'x-mimikyu-scheme';
const HOST_HEADER = 'x-mimikyu-host';
const PORT_HEADER = 'x-mimikyu-port';
const TRACE_HEADER = 'x-mimikyu-trace';
const MAX_BODY_HEADER = 'x-mimikyu-max-body-bytes';
const REJECT_HEADER = 'x-mimikyu-reject';
const IMPERSONATE_TARGET_HEADER = 'x-mimikyu-impersonate-target';
const TIMEOUT_SECONDS_HEADER = 'x-mimikyu-timeout-seconds';
const VERIFY_TLS_HEADER = 'x-mimikyu-verify-tls';
const FOLLOW_REDIRECTS_HEADER = 'x-mimikyu-follow-redirects';
const MAX_REDIRECTS_HEADER = 'x-mimikyu-max-redirects';
const AUTO_USER_AGENT_HEADER = 'x-mimikyu-auto-user-agent';
const DEFAULT_MAX_BODY_BYTES = 8 * 1024 * 1024;

function tokenMatches(candidate, expected) {
    const left = Buffer.from(candidate || '');
    const right = Buffer.from(expected);
    return left.length === right.length && timingSafeEqual(left, right);
}

function writeError(response, statusCode, message) {
    response.writeHead(statusCode, {
        'content-type': 'text/plain; charset=utf-8',
        'content-length': Buffer.byteLength(message),
        connection: 'close',
    });
    response.end(message);
}

function readBody(request, maximum) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        request.on('data', (chunk) => {
            size += chunk.length;
            if (size > maximum) {
                reject(Object.assign(new Error('Request body exceeds configured limit'), { statusCode: 413 }));
                request.destroy();
                return;
            }
            chunks.push(chunk);
        });
        request.on('end', () => resolve(Buffer.concat(chunks)));
        request.on('error', reject);
    });
}

function targetUrl(request) {
    const scheme = String(request.headers[SCHEME_HEADER] || '').toLowerCase();
    const host = String(request.headers[HOST_HEADER] || '');
    const port = String(request.headers[PORT_HEADER] || '');
    if (scheme !== 'http' && scheme !== 'https') {
        throw Object.assign(new Error('Invalid target scheme'), { statusCode: 400 });
    }
    if (!/^[a-zA-Z0-9.[\]:_-]+$/.test(host) || host.length > 255) {
        throw Object.assign(new Error('Invalid target host'), { statusCode: 400 });
    }
    if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
        throw Object.assign(new Error('Invalid target port'), { statusCode: 400 });
    }
    const path = request.url?.startsWith('http://') || request.url?.startsWith('https://')
        ? new URL(request.url).pathname + new URL(request.url).search
        : request.url || '/';
    return `${scheme}://${host}:${port}${path}`;
}

function responseHeaders(headers, body) {
    const result = { ...headers };
    result['content-length'] = body.length;
    return result;
}

function requestHeaders(request) {
    const result = {};
    for (const [key, value] of Object.entries(request.headers || {})) {
        if (key.toLowerCase().startsWith('x-mimikyu-')) continue;
        result[key] = value;
    }
    return result;
}

function singleHeader(headers, name) {
    const value = headers[name];
    if (Array.isArray(value)) {
        throw Object.assign(new Error('Invalid impersonation option'), { statusCode: 400 });
    }
    return value;
}

function booleanOption(headers, name, fallback, message) {
    const value = singleHeader(headers, name);
    if (value === undefined) return fallback;
    if (value === 'true') return true;
    if (value === 'false') return false;
    throw Object.assign(new Error(message), { statusCode: 400 });
}

function impersonationOptions(headers) {
    const target = singleHeader(headers, IMPERSONATE_TARGET_HEADER)
        ?? DEFAULT_IMPERSONATION_OPTIONS.impersonateTarget;
    if (!/^[a-z][a-z0-9_]{0,63}$/u.test(target)) {
        throw Object.assign(new Error('Invalid impersonation target'), { statusCode: 400 });
    }
    const timeoutSeconds = Number(singleHeader(headers, TIMEOUT_SECONDS_HEADER)
        ?? DEFAULT_IMPERSONATION_OPTIONS.timeoutSeconds);
    if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0 || timeoutSeconds > 3600) {
        throw Object.assign(new Error('Invalid impersonation timeout'), { statusCode: 400 });
    }
    const maxRedirects = Number(singleHeader(headers, MAX_REDIRECTS_HEADER)
        ?? DEFAULT_IMPERSONATION_OPTIONS.maxRedirects);
    if (!Number.isInteger(maxRedirects) || maxRedirects < 0 || maxRedirects > 100) {
        throw Object.assign(new Error('Invalid maximum redirect count'), { statusCode: 400 });
    }
    return {
        impersonateTarget: target,
        timeoutSeconds,
        verifyTls: booleanOption(
            headers,
            VERIFY_TLS_HEADER,
            DEFAULT_IMPERSONATION_OPTIONS.verifyTls,
            'Invalid TLS verification setting',
        ),
        followRedirects: booleanOption(
            headers,
            FOLLOW_REDIRECTS_HEADER,
            DEFAULT_IMPERSONATION_OPTIONS.followRedirects,
            'Invalid redirect setting',
        ),
        maxRedirects,
        autoUserAgent: booleanOption(
            headers,
            AUTO_USER_AGENT_HEADER,
            DEFAULT_IMPERSONATION_OPTIONS.autoUserAgent,
            'Invalid automatic User-Agent setting',
        ),
    };
}

export function createRelay({
    token,
    impersonationTransport,
    port = 0,
    host = '127.0.0.1',
    onRequest = () => {},
    isReady,
}) {
    const readyCheck = isReady || (() => impersonationTransport?.sessionActive === true);
    const server = createServer(async (request, response) => {
        if (request.url === '/health') {
            const ready = readyCheck();
            const body = JSON.stringify({
                engine: 'impersonation',
                impersonation: ready ? 'ready' : 'unavailable',
                session_active: impersonationTransport?.sessionActive === true,
            });
            response.writeHead(ready ? 200 : 503, {
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(body),
            });
            response.end(body);
            return;
        }
        if (request.url === '/targets' && request.method === 'GET') {
            const body = JSON.stringify(impersonationTransport?.getTargets() || {
                targets: [],
                categories: {},
            });
            response.writeHead(200, {
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(body),
            });
            response.end(body);
            return;
        }

        const trace = String(request.headers[TRACE_HEADER] || 'unknown');
        const started = Date.now();
        try {
            if (!tokenMatches(request.headers[TOKEN_HEADER], token)) {
                writeError(response, 403, 'Invalid Mimikyu agent token');
                return;
            }
            if (request.headers[REJECT_HEADER] === 'true') {
                writeError(response, 503, 'Mimikyu routing is unavailable; direct fallback is disabled');
                return;
            }
            if (!readyCheck() || !impersonationTransport) {
                writeError(response, 503, 'Mimikyu impersonation transport is not ready');
                return;
            }
            const url = targetUrl(request);
            const maximumHeader = Number(request.headers[MAX_BODY_HEADER]);
            const maximum = Number.isFinite(maximumHeader) && maximumHeader > 0
                ? maximumHeader
                : DEFAULT_MAX_BODY_BYTES;
            const options = impersonationOptions(request.headers);
            const body = await readBody(request, Math.min(maximum, 1024 * 1024 * 1024));
            const headers = requestHeaders(request);
            const result = await impersonationTransport.executeImpersonatedRequest({
                method: request.method || 'GET',
                url,
                headers: sanitizeImpersonationRequestHeaders(headers, options.autoUserAgent),
                body,
                ...options,
            });
            response.writeHead(
                result.statusCode,
                responseHeaders(result.headers, result.body),
            );
            response.end(request.method === 'HEAD' ? undefined : result.body);
            onRequest({
                trace,
                outcome: 'succeeded',
                statusCode: result.statusCode,
                durationMs: Date.now() - started,
            });
        } catch (error) {
            const statusCode = Number(error?.statusCode) || 502;
            const message = error instanceof Error ? error.message : String(error);
            if (response.headersSent) response.destroy();
            else writeError(response, statusCode, message);
            onRequest({ trace, outcome: 'failed', error: message, durationMs: Date.now() - started });
        }
    });
    server.on('upgrade', (request, socket) => {
        if (!tokenMatches(request.headers[TOKEN_HEADER], token)) {
            socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            return;
        }
        socket.end('HTTP/1.1 501 Not Implemented\r\nConnection: close\r\n\r\n');
    });

    return {
        server,
        listen: () => new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(port, host, () => resolve(server.address()));
        }),
        close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
    };
}
