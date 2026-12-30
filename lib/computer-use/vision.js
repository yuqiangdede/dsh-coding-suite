import { windowsOcr } from "./ocr.js";
export function visionConfig(env = process.env) {
    const model = env.DSH_SUITE_VISION_MODEL?.trim();
    if (model === 'windows-ocr')
        return { model, origin: 'Local', endpoint: 'local:ocr', token: undefined };
    if (!model || !env.DSH_SUITE_VISION_URL)
        return;
    try {
        const endpoint = new URL(env.DSH_SUITE_VISION_URL);
        const local = ['127.0.0.1', '[::1]'].includes(endpoint.hostname);
        if (endpoint.protocol !== 'https:' && !(local && endpoint.protocol === 'http:'))
            return;
        if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash)
            return;
        return { model, endpoint: endpoint.href, origin: endpoint.origin, token: env.DSH_SUITE_VISION_KEY };
    }
    catch {
        return;
    }
}
export async function recognizeWindow(config, png, signal) {
    if (!png.startsWith('iVBORw0KGgo') || png.length > 6_000_000)
        throw Error('invalid-image');
    signal.throwIfAborted();
    if (config.endpoint === 'local:ocr')
        return windowsOcr(png, signal);
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (config.token)
        headers.set('Authorization', 'Bearer ' + config.token);
    const response = await fetch(config.endpoint, {
        method: 'POST', headers, redirect: 'error', cache: 'no-store', signal,
        body: JSON.stringify({
            model: config.model, max_tokens: 512,
            messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,' + png } }] }],
        }),
    });
    if (!response.ok) {
        await response.body?.cancel();
        throw Error('vision-unavailable');
    }
    const text = (await response.json()).choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim() || text.includes(png.slice(0, 64)))
        throw Error('invalid-result');
    return text.slice(0, 2000);
}
