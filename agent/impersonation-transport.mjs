import {
    DEFAULT_IMPERSONATION_OPTIONS,
    sanitizeImpersonationRequestHeaders,
} from './impersonation-options.mjs';

export { sanitizeImpersonationRequestHeaders };

const DEFAULT_TARGET = DEFAULT_IMPERSONATION_OPTIONS.impersonateTarget;
const DEFAULT_TIMEOUT_SECONDS = DEFAULT_IMPERSONATION_OPTIONS.timeoutSeconds;
const DEFAULT_MAX_REDIRECTS = DEFAULT_IMPERSONATION_OPTIONS.maxRedirects;
const DEFAULT_MAX_CONNECTIONS = 32;
const DEFAULT_MAX_HOST_CONNECTIONS = 8;

const NATIVE_TARGET_ALIASES = Object.freeze({
    chrome: 'chrome154',
    edge: 'edge101',
    safari: 'safari270',
    safari_ios: 'safari270_ios',
    safari_beta: 'safari270',
    safari_ios_beta: 'safari270_ios',
    chrome_android: 'chrome131_android',
    firefox: 'firefox160',
    tor: 'tor145',
    safari15_3: 'safari153',
    safari15_5: 'safari155',
    safari17_0: 'safari170',
    safari17_2_ios: 'safari172_ios',
    safari18_0: 'safari180',
    safari18_0_ios: 'safari180_ios',
    safari18_4: 'safari184',
    safari18_4_ios: 'safari184_ios',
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
const REMOVED_RESPONSE_HEADERS = new Set([
    ...HOP_BY_HOP_HEADERS,
    'content-encoding',
]);

function requestError(statusCode, message) {
    return Object.assign(new Error(message), { statusCode });
}

function isTimeoutError(error) {
    return error?.name === 'Timeout'
        || error?.name === 'ConnectTimeout'
        || error?.name === 'ReadTimeout'
        || error?.code === 28;
}

function normalizeTimeout(value) {
    const timeout = Number(value ?? DEFAULT_TIMEOUT_SECONDS);
    if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 3600) {
        throw requestError(400, 'Invalid impersonation timeout');
    }
    return timeout;
}

function normalizeMaxRedirects(value) {
    const maximum = Number(value ?? DEFAULT_MAX_REDIRECTS);
    if (!Number.isInteger(maximum) || maximum < 0 || maximum > 100) {
        throw requestError(400, 'Invalid maximum redirect count');
    }
    return maximum;
}

function normalizeBoolean(value, fallback, message) {
    if (value === undefined) return fallback;
    if (typeof value !== 'boolean') throw requestError(400, message);
    return value;
}

function createTargetResolver(nativeTargets) {
    if (!Array.isArray(nativeTargets) || nativeTargets.length === 0) {
        throw new Error('Native impersonation targets are unavailable');
    }
    const nativeNames = new Set(nativeTargets.map((target) => target?.target_name).filter(Boolean));
    if (nativeNames.size === 0) {
        throw new Error('Native impersonation targets are unavailable');
    }
    return (candidate = DEFAULT_TARGET) => {
        if (typeof candidate !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/u.test(candidate)) {
            throw requestError(400, 'Invalid impersonation target');
        }
        const target = NATIVE_TARGET_ALIASES[candidate] || candidate;
        if (!nativeNames.has(target)) {
            throw requestError(400, 'Invalid impersonation target');
        }
        return target;
    };
}

function targetCatalog(nativeTargets) {
    const generic = Object.keys(NATIVE_TARGET_ALIASES);
    const nativeNames = nativeTargets.map((target) => target.target_name);
    const targets = [...generic, ...nativeNames];
    const matching = (predicate) => nativeTargets.filter(predicate).map((target) => target.target_name);
    return {
        targets,
        categories: {
            generic,
            chrome_desktop: matching((target) => target.browser === 'Chrome' && target.os !== 'Android'),
            chrome_android: matching((target) => target.browser === 'Chrome' && target.os === 'Android'),
            safari_desktop: matching((target) => target.browser === 'Safari' && target.os !== 'iOS'),
            safari_ios: matching((target) => target.browser === 'Safari' && target.os === 'iOS'),
            firefox: matching((target) => target.browser === 'Firefox'),
            edge: matching((target) => target.browser === 'Edge'),
            tor: matching((target) => target.browser === 'Tor'),
        },
    };
}

function sanitizeImpersonationResponseHeaders(headers, body) {
    const collected = new Map();
    const add = (name, value) => {
        const lower = String(name).toLowerCase();
        if (REMOVED_RESPONSE_HEADERS.has(lower) || lower === 'content-length' || value === undefined) {
            return;
        }
        const values = Array.isArray(value) ? value : [value];
        const existing = collected.get(lower) || [];
        existing.push(...values.map((item) => String(item)));
        collected.set(lower, existing);
    };

    if (headers && typeof headers.entries === 'function') {
        for (const [name, value] of headers.entries()) add(name, value);
    } else {
        for (const [name, value] of Object.entries(headers || {})) add(name, value);
    }

    const result = {};
    for (const [name, values] of collected) {
        result[name] = values.length === 1 ? values[0] : values;
    }
    result['content-length'] = body.length;
    return result;
}

export async function createImpersonationTransport({
    loadImpers = () => import('impers'),
    maxConnections = DEFAULT_MAX_CONNECTIONS,
    maxHostConnections = DEFAULT_MAX_HOST_CONNECTIONS,
} = {}) {
    const impers = await loadImpers();
    const library = await impers.resolveLibrary();
    const usingImpersonate = await impers.isUsingImpersonate();
    if (!library?.isImpersonate || usingImpersonate !== true) {
        throw new Error('Native curl-impersonate library is required');
    }

    const resolveTarget = createTargetResolver(impers.NATIVE_IMPERSONATE_TARGETS);
    const catalog = targetCatalog(impers.NATIVE_IMPERSONATE_TARGETS);
    let session;
    let active = false;
    try {
        session = new impers.Session({ maxConnections, maxHostConnections });
        active = true;
    } catch {
        throw new Error('Failed to initialize native impersonation session');
    }

    return {
        get sessionActive() {
            return active;
        },
        getTargets() {
            return {
                targets: [...catalog.targets],
                categories: Object.fromEntries(
                    Object.entries(catalog.categories).map(([name, values]) => [name, [...values]]),
                ),
            };
        },
        async executeImpersonatedRequest({
            method = 'GET',
            url,
            headers = {},
            body = Buffer.alloc(0),
            impersonateTarget = DEFAULT_TARGET,
            timeoutSeconds = DEFAULT_TIMEOUT_SECONDS,
            verifyTls = true,
            followRedirects = true,
            maxRedirects = DEFAULT_MAX_REDIRECTS,
            autoUserAgent = true,
        }) {
            if (!active || !session) throw requestError(503, 'Impersonation session is unavailable');
            const target = resolveTarget(impersonateTarget);
            const requestBody = Buffer.isBuffer(body) ? body : Buffer.from(body || '');
            const options = {
                headers: sanitizeImpersonationRequestHeaders(headers, autoUserAgent),
                timeout: normalizeTimeout(timeoutSeconds),
                verify: normalizeBoolean(verifyTls, true, 'Invalid TLS verification setting'),
                allowRedirects: normalizeBoolean(
                    followRedirects,
                    true,
                    'Invalid redirect setting',
                ),
                maxRedirects: normalizeMaxRedirects(maxRedirects),
                impersonate: target,
                defaultHeaders: true,
            };
            // libcurl turns POSTFIELDS into POST even for an empty buffer.
            // Omitting an empty body preserves the original GET/HEAD method.
            if (requestBody.length > 0) options.content = requestBody;
            if (typeof autoUserAgent !== 'boolean') {
                throw requestError(400, 'Invalid automatic User-Agent setting');
            }
            let nativeResponse;
            try {
                nativeResponse = await session.request(String(method).toUpperCase(), url, options);
            } catch (error) {
                if (isTimeoutError(error)) {
                    throw requestError(504, 'Impersonated request timed out');
                }
                if (error?.name === 'ImpersonateError') {
                    throw requestError(400, 'Invalid impersonation target');
                }
                throw requestError(502, 'Impersonated request failed');
            }
            const responseBody = Buffer.isBuffer(nativeResponse.content)
                ? nativeResponse.content
                : Buffer.from(nativeResponse.content || '');
            return {
                statusCode: nativeResponse.statusCode ?? nativeResponse.status,
                headers: sanitizeImpersonationResponseHeaders(nativeResponse.headers, responseBody),
                body: responseBody,
            };
        },
        async close() {
            if (!active && !session) return;
            active = false;
            const closing = session;
            session = undefined;
            if (closing) await closing.close();
        },
    };
}

let sharedTransport;
let sharedInitialization;

export async function initializeImpersonationTransport(options) {
    if (sharedTransport?.sessionActive) return sharedTransport;
    if (!sharedInitialization) {
        sharedInitialization = createImpersonationTransport(options)
            .then((transport) => {
                sharedTransport = transport;
                return transport;
            })
            .finally(() => {
                sharedInitialization = undefined;
            });
    }
    return sharedInitialization;
}

export async function executeImpersonatedRequest(options) {
    if (!sharedTransport?.sessionActive) {
        throw requestError(503, 'Impersonation session is unavailable');
    }
    return sharedTransport.executeImpersonatedRequest(options);
}

export async function closeImpersonationTransport() {
    if (sharedInitialization) await sharedInitialization.catch(() => {});
    const transport = sharedTransport;
    sharedTransport = undefined;
    if (transport) await transport.close();
}
