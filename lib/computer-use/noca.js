import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
const execute = promisify(execFile);
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
async function binaryFor(command, distro, signal) {
    if (process.env.DSH_SUITE_NOCA_PATH)
        return process.env.DSH_SUITE_NOCA_PATH;
    if (process.platform !== 'win32')
        return 'noca';
    const probe = async (...args) => (await execute(command, [...distro, '--exec', ...args], { timeout: 5000, windowsHide: true, signal, encoding: 'utf8' })).stdout.trim();
    const path = await probe('/usr/bin/which', 'noca').catch(() => '');
    if (path.startsWith('/'))
        return path;
    const home = await probe('/usr/bin/printenv', 'HOME');
    if (!home.startsWith('/'))
        throw Error('missing-home');
    const managed = home + '/dsh-noca-control/noca';
    if (await probe('/usr/bin/test', '-x', managed).then(() => true, () => false))
        return managed;
    return home + '/.local/opt/noca-0.0.2/noca';
}
export const runNoca = async (args, signal) => {
    const distro = process.env.DSH_SUITE_NOCA_DISTRO;
    const windows = process.platform === 'win32';
    const wsl = windows ? join(process.env.SystemRoot, 'System32', 'wsl.exe') : '';
    const base = distro ? ['--distribution', distro] : [];
    const binary = await binaryFor(wsl, base, signal);
    const command = windows ? wsl : binary;
    const prefix = windows ? [...base, '--exec', binary] : [];
    const { stdout } = await execute(command, [...prefix, ...args, '--output', 'json'], {
        timeout: 20000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, signal, encoding: 'utf8',
    });
    return JSON.parse(stdout);
};
function field(f) {
    return f?.status === 'present' && ['string', 'boolean', 'number'].includes(typeof f.value)
        ? String(f.value).slice(0, 256) : '';
}
function canonicalIp(address) {
    if (address.includes('%'))
        return '';
    switch (isIP(address)) {
        case 4: return address;
        case 6: return new URL('http://[' + address + ']').hostname.slice(1, -1);
        default: return '';
    }
}
function validVm(vm) {
    if (typeof vm?.id !== 'string' || vm.id === 'local' || !identifier.test(vm.id) ||
        !['byovm', 'multipass'].includes(vm.kind) || typeof vm.address !== 'string')
        return false;
    const ip = canonicalIp(vm.address);
    if (!ip || /^(0\.|127\.|169\.254\.|::|fe[89ab][0-9a-f]:|ff[0-9a-f]{2}:)/.test(ip))
        return false;
    if (isIP(ip) === 4 && Number(ip.split('.')[0]) >= 224)
        return false;
    return !Object.values(networkInterfaces()).some(entries => entries?.some(entry => canonicalIp(entry.address) === ip));
}
export async function nocaReadiness(run = runNoca) {
    const [inventory, gateway] = await Promise.allSettled([run(['vm', 'list']), run(['gateway', 'status'])]);
    const targets = [];
    if (inventory.status !== 'fulfilled' || !Array.isArray(inventory.value?.vms)) {
        return { status: 'cli-unavailable', targets };
    }
    if (gateway.status !== 'fulfilled' || gateway.value?.status !== 'connected') {
        return { status: 'gateway-unavailable', targets };
    }
    const vms = inventory.value.vms.filter(validVm);
    if (!vms.length)
        return { status: 'vm-missing', targets };
    try {
        const result = await run(['sandbox', 'list']);
        for (const s of result.sandboxes) {
            if (typeof s?.id !== 'string' || s.state !== 'ready' || s.interface !== 'lite' || !identifier.test(s.id) || !s.linked_vm || !identifier.test(s.linked_vm))
                continue;
            if (vms.some((v) => v.id === s.linked_vm))
                targets.push('noca://' + s.id + '/' + s.linked_vm);
        }
        return { status: targets.length ? 'bound' : 'lite-missing', targets };
    }
    catch {
        return { status: 'gateway-unavailable', targets };
    }
}
export function nocaEngine(exit, run = runNoca) {
    const id = randomUUID();
    const abort = new AbortController();
    let sandbox = '', vm = '', address = '', stateId = '';
    let started = false;
    let starting;
    let cleanup;
    let root = '';
    let page = '', browserId = '', fingerprint = '';
    let browserStart;
    const indices = new Map();
    const actions = new Map();
    async function binding(signal) {
        const { sandbox: record } = await run(['sandbox', 'status', sandbox], signal);
        if (record?.id !== sandbox || record.state !== 'ready' || record.interface !== 'lite' || record.linked_vm !== vm)
            throw Error('binding');
        const { vms } = await run(['vm', 'list'], signal);
        const target = vms.find((v) => v.id === vm);
        if (!validVm(target) || (address && address !== target.address))
            throw Error('target');
        address = target.address;
    }
    async function owned(signal) {
        const session = await run(['task', 'session', 'status', sandbox, '--limit', '1'], signal);
        if (session.session_id !== id || session.status !== 'running')
            throw Error('session');
    }
    async function terminate() {
        abort.abort();
        actions.clear();
        indices.clear();
        if (!starting)
            return;
        await starting.catch(() => { });
        await browserStart?.catch(() => { });
        await binding();
        const prior = await run(['task', 'session', 'status', sandbox, '--session-id', id, '--limit', '1']);
        if (prior.session_id !== id)
            throw Error('different-session');
        if (browserStart && !browserId)
            throw Error('browser-session-unknown');
        if (browserId) {
            if (prior.status !== 'running')
                throw Error('browser-cleanup-unknown');
            await browserCall('/session/cleanup', {}, true);
            browserId = '';
            browserStart = undefined;
        }
        if (['interrupted', 'succeeded', 'failed'].includes(prior.status))
            return;
        if (prior.status !== 'running')
            throw Error('unconfirmed');
        await owned();
        const result = await run(['task', 'session', 'terminate', sandbox, '--status', 'interrupted']);
        if (result.session_id !== id || result.status !== 'interrupted')
            throw Error('unconfirmed');
    }
    function stop() { return cleanup ??= terminate(); }
    async function browserCall(path, args, closing = false) {
        const signal = closing ? undefined : abort.signal;
        await binding(signal);
        await owned(signal);
        signal?.throwIfAborted();
        const body = browserId ? { session_id: browserId, ...args } : args;
        const result = await run(['task', 'send', sandbox, '--service', 'browser', '--method', 'POST', '--path', path,
            '--timeout', '12', '--json', JSON.stringify(body)], path === '/session/initiate' ? undefined : signal);
        if (result.session_id !== id || result.status_code !== 200 || !result.body)
            throw Error('browser-request');
        return path === '/session/initiate' ? result.body.session_id : result.body.result;
    }
    async function webState() {
        const state = await browserCall('/state/get_current_state', {});
        const tabs = state?.tabs?.filter((tab) => tab.url === page);
        if (state?.url !== page || tabs?.length !== 1 || !tabs[0].target_id ||
            typeof state.interactive_elements !== 'string' || /type=password|one-time-code/i.test(state.interactive_elements))
            throw Error('browser-target');
        return { text: state.interactive_elements, identity: JSON.stringify([tabs[0].target_id, state.interactive_elements]) };
    }
    async function web(action) {
        if (!browserStart) {
            browserStart = browserCall('/session/initiate', {}).then(value => {
                if (typeof value !== 'string' || !value)
                    throw Error('browser-init');
                browserId = value;
            });
            await browserStart;
            await browserCall('/navigation/go_to_url', { url: page });
        }
        if (action.op !== 'observe') {
            const entry = indices.get(action.id);
            indices.clear();
            if (!entry || entry.op !== action.op || (await webState()).identity !== fingerprint)
                throw Error('stale');
            if (action.op === 'replace')
                await browserCall('/interaction/input_text', { index: entry.index, text: action.text });
            else
                await browserCall('/interaction/click_element', { index: entry.index });
        }
        const state = await webState();
        fingerprint = state.identity;
        indices.clear();
        const rows = [];
        const lines = state.text.split('\n').map(line => line.trim());
        for (const [i, line] of lines.entries()) {
            if (!line || rows.length >= 100)
                continue;
            const tag = /^(?:\|SHADOW\(open\)\|)?\[(\d+)\]<(input|button|textarea)\b(.*)\/>$/.exec(line);
            const key = randomUUID();
            if (!tag) {
                if (!/\[\d+\]</.test(line))
                    rows.push({ id: key, kind: 'text', name: line.slice(0, 256) });
                continue;
            }
            const [, number, kind, attrs] = tag;
            if (/\bdisabled\b|\breadonly\b|\btype=(?!text\b|search\b|email\b|button\b|submit\b)/i.test(attrs))
                continue;
            const label = /\baria-label=(.+?)(?= [\w-]+=|$)/.exec(attrs)?.[1]?.trim();
            const button = kind === 'button' || /\btype=(button|submit)\b/.test(attrs);
            const name = label || (button ? lines[i + 1] : undefined);
            if (!name || name.length > 256 || /\[\d+\]</.test(name))
                continue;
            const op = button ? 'invoke' : 'replace';
            indices.set(key, { index: Number(number), op });
            rows.push({ id: key, kind, name, action: op });
        }
        return { rows, url: page, documentTitle: vm };
    }
    async function send(path, body) {
        const signal = abort.signal;
        await binding(signal);
        await owned(signal);
        signal.throwIfAborted();
        const result = await run(['task', 'send', sandbox, '--service', 'computer', '--method', 'POST', '--path', path,
            '--timeout', '12', '--json', JSON.stringify(body)], signal);
        if (result.session_id !== id || result.status_code !== 200 || result.body?.ok !== true)
            throw Error('request');
        return result.body.data;
    }
    async function observe() {
        const data = await send('/accessibility/snapshot', {
            scope: root ? { type: 'root', root_id: root } : { type: 'active_window' },
            view: 'tree', retain: true, max_nodes: 500, max_depth: 25,
        });
        const state = data.state;
        if (!state.retained || !state.header.state_id || !state.header.root_id ||
            (root && root !== state.header.root_id))
            throw Error('invalid-snapshot');
        root = state.header.root_id;
        stateId = state.header.state_id;
        actions.clear();
        const rows = [];
        for (const node of state.outline) {
            if (node.protected !== false || !node.ref || !Array.isArray(node.actions))
                continue;
            const action = ['set_text', 'press', 'invoke'].find(a => node.actions.includes(a));
            const name = field(node.name) || field(node.text);
            if (!action && !name)
                continue;
            const key = randomUUID();
            if (action)
                actions.set(key, { ref: node.ref, action });
            const value = action === 'set_text' && node.value?.status === 'not_supported'
                ? field(node.text) : field(node.value);
            rows.push({ id: key, name, kind: node.role, value,
                action: action === 'set_text' ? 'replace' : action ? 'invoke' : undefined });
            if (rows.length >= 100)
                break;
        }
        return { rows, documentTitle: vm + ' · ' + root };
    }
    return {
        stop,
        reconcile: terminate,
        async run(title, action, titles = [title]) {
            try {
                abort.signal.throwIfAborted();
                if (!started) {
                    const [bindingName, webUrl] = title.split('?web=', 2);
                    if (webUrl !== undefined) {
                        const url = new URL(webUrl);
                        if (!/^https?:$/.test(url.protocol) || url.hostname !== '127.0.0.1' || !url.port ||
                            url.username || url.password || url.href !== webUrl || title !== bindingName + '?web=' + webUrl)
                            throw Error('web-target');
                        page = url.href;
                    }
                    const parts = bindingName.slice('noca://'.length).split('/');
                    if (titles.length !== 1 || !title.startsWith('noca://') || parts.length !== 2 ||
                        !parts.every(p => identifier.test(p)) || parts[1] === 'local' || action.op !== 'observe')
                        throw Error('target');
                    [sandbox, vm] = parts;
                    await binding(abort.signal);
                    abort.signal.throwIfAborted();
                    starting = run(['task', 'session', 'start', sandbox, '--session-id', id]);
                    const session = await starting;
                    if (session.session_id !== id || session.status !== 'running')
                        throw Error('session');
                    started = true;
                }
                if (page)
                    return await web(action);
                if (action.op !== 'observe') {
                    const entry = actions.get(action.id);
                    actions.clear();
                    if (!entry || (entry.action === 'set_text') !== (action.op === 'replace'))
                        throw Error('stale');
                    const tx = await send('/actions', { state_id: stateId, idempotency_key: randomUUID(), deadline_ms: 10000,
                        actions: [{ action: entry.action, target: { ref: entry.ref }, ...(action.op === 'replace' ? { text: action.text } : {}) }] });
                    const result = tx.results?.[0];
                    if (result?.execution?.status !== 'dispatched' || !['completed', 'not_needed'].includes(result.cleanup?.status)) {
                        throw Error('unknown');
                    }
                }
                return await observe();
            }
            catch {
                exit(starting ? 'vm-result-unknown' : 'vm-unavailable');
                throw Error('noca-unavailable');
            }
        },
    };
}
