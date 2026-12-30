import { DesktopTasks } from "./tasks.js";
import { windowsEngine, withEmergencyStop } from "./windows.js";
import { browserEngine } from "./browser.js";
import { nocaEngine } from "./noca.js";
import { DesktopMode } from "./setup.js";
import { visionConfig } from "./vision.js";
export function desktopTool(tasks, local = () => true, mode) {
    return {
        name: 'suite_desktop',
        description: 'Request an authorized test window, URL or noca://sandbox-id/vm-id in Computer control. Observe its controls and progress. Propose invoke or replace with key, nonce and control id. Changes require panel approval. Non-sensitive test data only.',
        parameters: {
            type: 'object', additionalProperties: false, required: ['op'],
            properties: {
                op: { type: 'string', enum: ['request', 'observe', 'switch', 'invoke', 'replace'] },
                target: { type: 'string', description: 'Requested target or exact authorized title to switch to.' },
                id: { type: 'string' }, text: { type: 'string' }, key: { type: 'string' }, nonce: { type: 'string' },
            },
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: String(value) }],
        },
        async execute(args, exec) {
            const session = exec.agent?.id;
            if (!local()) {
                tasks.dispose();
                return 'unavailable';
            }
            if (!session || exec.host || exec.signal.aborted || !args || typeof args !== 'object')
                return 'unavailable';
            const a = args;
            try {
                const state = tasks.view(session);
                if (a.op === 'request') {
                    if (mode && !mode.accepts(a.target))
                        return 'Rejected by Computer control mode. Check the panel.';
                    tasks.request(session, a.target);
                    return 'Awaiting authorization in Computer control. No connection made.';
                }
                if (state.state === 'idle')
                    return 'Open Computer control and authorize a test window first.';
                if (a.op === 'switch')
                    return JSON.stringify(await tasks.control(session, a.key, a.nonce, 'switch', a.target));
                if (a.op === 'observe') {
                    if (state.state !== 'ready' || !state.key || !state.nonce)
                        return JSON.stringify(state);
                    return JSON.stringify(await tasks.control(session, state.key, state.nonce, 'refresh'));
                }
                if (a.op !== 'invoke' && a.op !== 'replace')
                    return 'Rejected.';
                tasks.propose(session, a.key, a.nonce, a);
                return 'Pending user confirmation in Computer control. No action executed.';
            }
            catch {
                return 'Rejected or stale action. Observe again.';
            }
        },
    };
}
export function mountDesktop(ctx) {
    if (process.platform !== 'win32' || process.env.DSH_SUITE_DESKTOP === 'off')
        return;
    ctx.inject(['connection', 'webServer'], scope => {
        const local = () => /^(::1|(?:::ffff:)?127(?:\.\d{1,3}){3})$/.test(scope.webServer.host ?? '') &&
            !scope.connection.allowsRemoteAuthorities;
        if (!local() || !scope.connection.fetch)
            return;
        const vision = visionConfig();
        const mode = new DesktopMode();
        scope.on('webserver/index-inject', table => {
            if (local())
                table.push({ kind: 'global', name: '__DSH_SUITE_WINDOWS_UIA__', value: true });
            if (local() && vision)
                table.push({ kind: 'global', name: '__DSH_SUITE_VISION__', value: vision.origin + ' · ' + vision.model });
        });
        const tasks = new DesktopTasks([
            { name: 'Windows UIA', target: 'windows', available: () => local() && mode.allows(false) && process.env.DSH_SUITE_WINDOWS !== 'off',
                create: exit => windowsEngine(exit, vision) },
            { name: 'Playwright', target: 'browser', available: () => local() && mode.allows(false) && process.env.DSH_SUITE_BROWSER !== 'off',
                create: exit => withEmergencyStop(browserEngine(exit, vision), exit) },
            { name: 'NOCA Lite', target: 'vm', available: () => local() && mode.allows(true),
                create: exit => withEmergencyStop(nocaEngine(exit), exit) },
        ]);
        scope.effect(() => () => tasks.dispose());
        scope.inject(['tools'], child => {
            child.effect(() => child.tools.register(desktopTool(tasks, local, mode)));
        });
        scope.connection.fetch.register({
            path: '/api/coding-suite/desktop', methods: ['POST'], requestBody: 'buffered',
            async fetch(request) {
                const reply = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
                if (!local()) {
                    tasks.dispose();
                    return reply({}, 403);
                }
                if (request.headers.get('content-type')?.split(';')[0] !== 'application/json')
                    return reply({}, 415);
                try {
                    const body = await request.text();
                    if (body.length > 4096)
                        return reply({}, 413);
                    const { session, command, key, nonce, title, action, vm } = JSON.parse(body);
                    if (!session || typeof session !== 'string')
                        throw Error();
                    if (command === 'view')
                        return reply(tasks.view(session));
                    if (command === 'progress') {
                        const { state, events } = tasks.view(session);
                        return reply({ state, step: events?.at(-1)?.step });
                    }
                    if (command === 'panel' || command === 'mode' || command === 'prepare' || command === 'grant-docker') {
                        if (command !== 'panel') {
                            if (!tasks.canConfigure)
                                throw Error('busy');
                            if (command === 'mode') {
                                mode.set(vm);
                                tasks.clearRequests();
                            }
                            else if (command === 'grant-docker')
                                mode.grantDocker(action);
                            else
                                mode.check(true);
                        }
                        else if (mode.snapshot().status === 'idle' && tasks.canConfigure)
                            mode.check(true);
                        return reply({ ...tasks.view(session), mode: mode.snapshot(), locked: !tasks.canConfigure });
                    }
                    if (command === 'dismiss') {
                        tasks.dismiss(session);
                        return reply(tasks.view(session));
                    }
                    if (command === 'start' && mode.accepts(title))
                        return reply(await tasks.start(session, title));
                    if (command === 'propose')
                        return reply(tasks.propose(session, key, nonce, action));
                    return reply(await tasks.control(session, key, nonce, command, title));
                }
                catch {
                    return reply({ error: 'invalid-or-stale' }, 409);
                }
            },
        });
    });
}
