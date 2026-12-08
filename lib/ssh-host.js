import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { SshProfiles } from "./ssh-profiles.js";
function loopback(address) {
    return address === '::1' || /^127(?:\.\d{1,3}){3}$/.test(address?.replace(/^::ffff:/, '') ?? '');
}
function respond(status, value) {
    return Response.json(value, {
        status,
        headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
    });
}
async function readBody(request) {
    const mediaType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    if (mediaType !== 'application/json')
        throw new Error('invalid-request');
    const body = await request.arrayBuffer();
    if (body.byteLength > 64 * 1024)
        throw new Error('invalid-request');
    try {
        return JSON.parse(new TextDecoder().decode(body));
    }
    catch {
        throw new Error('invalid-request');
    }
}
export function mountSshProfiles(ctx) {
    let vault;
    ctx.inject(['credentials'], (child) => {
        child.effect(() => {
            const provider = child.credentials;
            const key = (id) => ('coding-suite/ssh-' + id);
            const adapter = {
                has: async (id) => (await provider.describeRecord(key(id))).configured,
                read: async (id) => {
                    const record = await provider.readRecord(key(id));
                    return record?.kind === 'api-key' ? record.key : undefined;
                },
                write: async (id, value) => {
                    if (value === null)
                        await provider.deleteRecord(key(id));
                    else
                        await provider.modifyRecord(key(id), async () => ({ kind: 'api-key', key: value }));
                },
            };
            vault = adapter;
            return () => { if (vault === adapter)
                vault = undefined; };
        });
    });
    const profiles = new SshProfiles(resolve(process.env.DSH_HOME?.trim() || resolve(homedir(), '.dsh'), 'coding-suite', 'ssh-profiles.json'), () => vault);
    ctx.inject(['systemPrompt'], (child) => {
        child.systemPrompt.context({
            name: 'coding-suite:ssh-profiles',
            order: 1062,
            required: true,
            interpolate: false,
            text: ({ scope }) => {
                const session = scope?.id;
                return profiles.context(typeof session === 'string' ? session : undefined);
            },
        });
    });
    ctx.inject(['connection', 'webServer'], (child) => {
        child.connection.fetch?.register({
            path: '/api/coding-suite/ssh-profiles',
            methods: ['POST'],
            requestBody: 'buffered',
            async fetch(request) {
                if (!loopback(child.webServer.host) || child.connection.allowsRemoteAuthorities) {
                    return respond(403, { error: 'local-only' });
                }
                try {
                    return respond(200, await profiles.dispatch(await readBody(request)));
                }
                catch (error) {
                    const code = error instanceof Error ? error.message : '';
                    if (code === 'credentials-unavailable' || code === 'missing-profile') {
                        return respond(409, { error: code });
                    }
                    if (code === 'invalid-request') {
                        return respond(400, { error: 'invalid-request' });
                    }
                    return respond(500, { error: 'storage-error' });
                }
            },
        });
    });
}
