export const DEFAULT_IMPERSONATION_OPTIONS = Object.freeze({
    impersonateTarget: 'chrome',
    timeoutSeconds: 30,
    verifyTls: true,
    followRedirects: true,
    maxRedirects: 10,
    autoUserAgent: true,
});

const HOP_BY_HOP_HEADERS = new Set([
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'proxy-connection',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
]);
const ALWAYS_REMOVED_REQUEST_HEADERS = new Set([
    ...HOP_BY_HOP_HEADERS,
    'accept-encoding',
    'content-length',
    'host',
]);

export function sanitizeImpersonationRequestHeaders(headers = {}, autoUserAgent = true) {
    const connectionTokens = new Set();
    for (const [name, value] of Object.entries(headers || {})) {
        if (name.toLowerCase() !== 'connection') continue;
        const values = Array.isArray(value) ? value : [value];
        for (const item of values) {
            for (const token of String(item).split(',')) {
                connectionTokens.add(token.trim().toLowerCase());
            }
        }
    }
    const result = {};
    for (const [name, value] of Object.entries(headers || {})) {
        const lower = name.toLowerCase();
        if (lower.startsWith('x-mimikyu-')
            || ALWAYS_REMOVED_REQUEST_HEADERS.has(lower)
            || connectionTokens.has(lower)
            || (autoUserAgent && lower === 'user-agent')
            || value === undefined) {
            continue;
        }
        result[name] = value;
    }
    return result;
}
