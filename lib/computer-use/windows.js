import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { recognizeWindow } from "./vision.js";
export function windowsEngine(onExit, vision) {
    const abort = new AbortController();
    const modern = join(process.env.ProgramFiles, 'PowerShell', '7', 'pwsh.exe');
    const shell = process.env.DSH_SUITE_PWSH || (existsSync(modern) ? modern :
        join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
    const env = { ...process.env };
    delete env.DSH_SUITE_VISION_KEY;
    const worker = spawn(shell, ['-NoProfile', '-NonInteractive', '-File',
        fileURLToPath(new URL('./windows.ps1', import.meta.url))], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = createInterface({ input: worker.stdout });
    let closed = false;
    let ready = false;
    let notifyReady;
    const registered = new Promise(resolve => { notifyReady = resolve; });
    let pending;
    function stop(reason = 'stopped') {
        if (closed)
            return;
        closed = true;
        notifyReady(false);
        abort.abort();
        worker.kill();
        lines.close();
        pending?.reject(new Error(reason));
        pending = undefined;
        onExit(reason);
    }
    worker.on('error', () => stop('worker-unavailable'));
    worker.stdin.on('error', () => stop('worker-unavailable'));
    worker.on('exit', code => stop(code === 23 ? 'hotkey-conflict' : code === 24 ? 'emergency-stop' : 'worker-unavailable'));
    lines.on('line', line => {
        if (closed)
            return;
        try {
            const data = JSON.parse(line);
            if (!ready && data.ready === true) {
                ready = true;
                notifyReady(true);
                if (pending)
                    worker.stdin.write(pending.payload);
            }
            else if (ready && pending && Array.isArray(data.rows)) {
                const request = pending;
                const observation = { rows: data.rows, pid: data.pid };
                if (vision && data.png && data.rows.length === 0) {
                    void recognizeWindow(vision, data.png, abort.signal).then(description => {
                        if (closed || pending !== request)
                            return;
                        pending = undefined;
                        request.resolve({ ...observation, description });
                    }, () => {
                        if (closed || pending !== request)
                            return;
                        pending = undefined;
                        request.reject(Error('vision-unavailable'));
                    });
                }
                else {
                    pending = undefined;
                    request.resolve(observation);
                }
            }
            else
                stop('target-or-result-unknown');
        }
        catch {
            stop('invalid-response');
        }
    });
    return {
        registered,
        stop,
        async run(title, action, titles) {
            if (closed || pending)
                throw new Error('worker-busy');
            const timeout = setTimeout(() => stop('timeout-result-unknown'), 15000);
            try {
                return await new Promise((resolve, reject) => {
                    pending = { resolve, reject, payload: JSON.stringify({ ...action, title, titles, vision: Boolean(vision) }) + '\n' };
                    if (ready)
                        worker.stdin.write(pending.payload);
                });
            }
            finally {
                clearTimeout(timeout);
            }
        },
    };
}
export function withEmergencyStop(engine, exit) {
    let stopped = false;
    const guard = windowsEngine(reason => { if (!stopped)
        exit(reason); });
    const timeout = setTimeout(() => guard.stop('worker-unavailable'), 12000);
    void guard.registered.then(() => clearTimeout(timeout));
    return {
        reconcile: engine.reconcile,
        async run(...args) {
            if (!await guard.registered || stopped)
                throw Error('stopped');
            return engine.run(...args);
        },
        stop() {
            stopped = true;
            guard.stop();
            return engine.stop();
        },
    };
}
