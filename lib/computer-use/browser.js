import { randomUUID } from 'node:crypto';
import { recognizeWindow } from "./vision.js";
const selector = 'button,a[href],textarea,input,select,[role="button"],[role="alert"],[role="status"],output,h1,h2,p';
function describe(node) {
    if (!(node instanceof HTMLElement) || !node.getClientRects().length ||
        node.closest('[hidden],[aria-hidden=true],[inert]') || getComputedStyle(node).visibility !== 'visible')
        return null;
    const input = node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement;
    if (input && (node.type === 'password' || node.type === 'file' || node.type === 'hidden' ||
        /password|one-time-code|cc-/i.test(node.autocomplete)))
        return null;
    const name = node.getAttribute('aria-label') || (input && (node.labels?.[0]?.innerText || node.placeholder || node.name)) ||
        node.innerText || node.title || (input && node.type === 'submit' && node.value) || node.tagName;
    const editable = input && ['text', 'search', 'textarea', 'url', 'email', 'tel', 'number'].includes(node.type);
    const clickable = node.matches('button,a[href],[role="button"],input[type=button],input[type=submit],input[type=checkbox],input[type=radio]');
    const blocked = node.matches(':disabled,[aria-disabled=true]');
    const action = blocked ? undefined : editable && !node.readOnly && node.value.length <= 256
        ? 'replace' : clickable ? 'invoke' : undefined;
    const form = node.closest('form');
    return {
        name: name.slice(0, 240), kind: node.tagName, action,
        value: editable ? node.value.slice(0, 256) : undefined,
        destination: node instanceof HTMLAnchorElement ? node.href : form?.action,
        identity: [node.id, node.getAttribute('name'), node.getAttribute('type'), name, form?.method],
    };
}
export function browserEngine(exit, vision) {
    let browser;
    let context;
    let origin = '';
    let stopped = false;
    let closing;
    let reason = 'stopped';
    let active;
    const tabs = new Map();
    const references = new Map();
    const abort = new AbortController();
    function stop(why = 'stopped') {
        if (stopped)
            return closing;
        stopped = true;
        reason = why;
        abort.abort();
        references.clear();
        tabs.clear();
        closing = browser?.close();
        exit(why);
        return closing;
    }
    function check() {
        if (stopped)
            throw Error(reason);
    }
    async function open(title, titles) {
        if (!context) {
            const urls = titles.map(value => new URL(value));
            origin = urls[0].origin;
            if (urls.some(url => url.origin !== origin || !['http:', 'https:'].includes(url.protocol) ||
                url.username || url.password))
                throw Error('invalid-origin');
            const { chromium } = await import('playwright-core');
            check();
            const executablePath = process.env.DSH_SUITE_BROWSER_PATH;
            const instance = await chromium.launch({
                ...(executablePath ? { executablePath } : { channel: 'msedge' }),
                headless: true, timeout: 15000,
            });
            if (stopped) {
                await instance.close();
                check();
            }
            browser = instance;
            browser.on('disconnected', () => stop('browser-disconnected'));
            context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block' });
            context.setDefaultTimeout(5000);
            await context.routeWebSocket('**/*', socket => socket.close());
            await context.route('**/*', async (route) => {
                const request = route.request();
                try {
                    const url = new URL(request.url());
                    if (stopped || url.origin !== origin || url.username || url.password ||
                        (request.isNavigationRequest() && ![...tabs.values()].some(p => p.mainFrame() === request.frame()))) {
                        await route.abort();
                        if (request.isNavigationRequest())
                            stop('navigation-blocked');
                        return;
                    }
                    const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 6000 });
                    try {
                        const location = response.headers().location;
                        if (location && new URL(location, url).origin !== origin) {
                            await route.abort();
                            stop('navigation-blocked');
                            return;
                        }
                        if ([401, 403].includes(response.status())) {
                            await route.abort();
                            stop('login-required');
                            return;
                        }
                        if (!stopped)
                            await route.fulfill({ response });
                    }
                    finally {
                        await response.dispose();
                    }
                }
                catch {
                    await route.abort().catch(() => { });
                    stop('browser-result-unknown');
                }
            });
        }
        check();
        let page = tabs.get(title);
        if (!page) {
            page = await context.newPage();
            tabs.set(title, page);
            page.on('dialog', dialog => { void dialog.dismiss().catch(() => { }); stop('dialog-blocked'); });
            page.on('popup', () => stop('navigation-blocked'));
            page.on('close', () => stop('browser-disconnected'));
            await page.goto(title, { waitUntil: 'domcontentloaded', timeout: 10000 });
        }
        check();
        return page;
    }
    async function observe(page) {
        for (const { element } of references.values())
            await element.dispose().catch(() => { });
        references.clear();
        const url = page.url();
        if (new URL(url).origin !== origin)
            throw Error('origin');
        if (await page.locator('input[type=password]:visible').count()) {
            stop('login-required');
            check();
        }
        const rows = [];
        for (const element of (await page.$$(selector)).slice(0, 100)) {
            const data = await element.evaluate(describe);
            if (!data) {
                await element.dispose();
                continue;
            }
            const id = randomUUID();
            const { identity, ...row } = data;
            rows.push({ id, ...row });
            references.set(id, { element, url, fingerprint: JSON.stringify(data) });
        }
        const result = { rows, url, documentTitle: await page.title() };
        if (!rows.length && vision && page.frames().length === 1 &&
            !(await page.locator('input,textarea,[contenteditable]').count())) {
            const png = await page.screenshot({ type: 'png' });
            check();
            if (page.url() === url && page.frames().length === 1 &&
                !(await page.locator('input,textarea,[contenteditable]').count())) {
                result.description = await recognizeWindow(vision, png.toString('base64'), abort.signal)
                    .catch(() => { throw Error('vision-unavailable'); });
            }
        }
        check();
        return result;
    }
    async function run(title, action, titles = [title]) {
        check();
        const timeout = setTimeout(() => stop('browser-result-unknown'), 25000);
        try {
            const page = await open(title, titles);
            if (action.op !== 'observe') {
                const ref = references.get(action.id);
                if (!ref || active !== page || page.url() !== ref.url)
                    throw Error('stale');
                const data = await ref.element.evaluate(describe);
                if (!data || data.action !== action.op || JSON.stringify(data) !== ref.fingerprint)
                    throw Error('stale');
                check();
                references.delete(action.id);
                if (action.op === 'replace')
                    await ref.element.fill(action.text);
                else
                    await ref.element.click();
                await page.waitForLoadState('domcontentloaded');
            }
            active = page;
            return await observe(page);
        }
        catch (error) {
            if (action.op === 'observe' && error instanceof Error && error.message === 'vision-unavailable')
                throw error;
            stop(action.op === 'observe' ? 'browser-unavailable' : 'browser-result-unknown');
            throw error;
        }
        finally {
            clearTimeout(timeout);
        }
    }
    return { run, stop };
}
