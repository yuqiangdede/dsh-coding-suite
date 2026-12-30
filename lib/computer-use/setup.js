import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { nocaReadiness, runNoca } from "./noca.js";
const execute = promisify(execFile);
const empty = (status) => ({ status, targets: [] });
export const prepareNoca = async (notify) => {
    const distro = process.env.DSH_SUITE_NOCA_DISTRO;
    const wsl = join(process.env.SystemRoot, 'System32', 'wsl.exe');
    const invoke = async (args, root = false, timeout = 15000) => {
        const { stdout } = await execute(wsl, [...(distro ? ['--distribution', distro] : []),
            ...(root ? ['--user', 'root'] : []), '--exec', ...args], { windowsHide: true, timeout, encoding: 'utf8', maxBuffer: 8388608 });
        return stdout.trim();
    };
    const existing = await nocaReadiness();
    const home = await invoke(['/usr/bin/printenv', 'HOME']).catch(() => '');
    if (!home.startsWith('/'))
        return empty('wsl-required');
    const wrapper = home + '/dsh-noca-control/noca';
    const configured = process.env.DSH_SUITE_NOCA_PATH;
    const managed = configured ? configured === wrapper :
        !(await invoke(['/usr/bin/which', 'noca']).catch(() => '')) &&
            await invoke(['/usr/bin/test', '-x', wrapper]).then(() => true, () => false);
    if (configured && !managed && configured !== home + '/.local/opt/noca-0.0.2/noca')
        return existing;
    if (existing.status === 'bound') {
        if (!managed)
            return existing;
        const tools = ['docker', 'qemu-system-x86_64', 'qemu-img', 'genisoimage', 'cosign', 'ssh', 'curl'];
        if (await invoke(['/usr/bin/which', ...tools]).then(() => true, () => false))
            return existing;
    }
    const script = readFileSync(new URL('./install.sh', import.meta.url), 'utf8').replace(/^\uFEFF/, '').replace(/\r/g, '');
    const install = (operation, root) => invoke(['/bin/bash', '-c', script, 'dsh-noca', operation,
        managed ? 'managed' : 'standard'], root, 900000);
    try {
        notify('installing-runtime');
        await install('runtime', true);
        notify('installing-cli');
        await install('cli', false);
    }
    catch (error) {
        const code = error.code;
        return empty(code === 41 ? 'ubuntu-required' : code === 42 ? 'checksum-error' : 'install-error');
    }
    notify('starting-gateway');
    if (managed) {
        if (existing.status === 'gateway-unavailable' || existing.status === 'cli-unavailable') {
            await install('start', true).catch(() => { });
        }
    }
    else {
        const exists = await invoke(['/usr/bin/test', '-f', home + '/.noca/credential-store.json']).then(() => true, () => false);
        if (!exists)
            await runNoca(['credentials', 'configure', '--backend', 'systemd']).catch(() => { });
        await invoke([configured || (await invoke(['/usr/bin/which', 'noca']).catch(() => ''))
                || home + '/.local/opt/noca-0.0.2/noca', 'gateway', 'start', '--output', 'json'], false, 600000).catch(() => { });
    }
    return nocaReadiness();
};
export class DesktopMode {
    file;
    prepare;
    vm = false;
    busy = false;
    result = empty('idle');
    constructor(file = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'coding-suite', 'desktop-mode.json'), prepare = prepareNoca) {
        this.file = file;
        this.prepare = prepare;
        try {
            const saved = JSON.parse(readFileSync(file, 'utf8'));
            if (typeof saved.vm !== 'boolean')
                throw Error('invalid-mode');
            this.vm = saved.vm;
        }
        catch (error) {
            if (error.code !== 'ENOENT') {
                this.vm = true;
                this.result = empty('config-error');
            }
        }
    }
    snapshot() {
        return { ...this.result, vm: this.vm, busy: this.busy, disabled: process.env.DSH_SUITE_NOCA === 'off' };
    }
    allows(vm) {
        return !this.busy && this.vm === vm && (!vm || (process.env.DSH_SUITE_NOCA !== 'off' && this.result.status === 'bound'));
    }
    accepts(title) {
        if (typeof title !== 'string')
            return false;
        if (!this.vm)
            return this.allows(false) && !title.split(/\r?\n/).some(line => /^noca:\/\//i.test(line.trim()));
        return this.allows(true) && this.result.targets.some(target => title === target || title.startsWith(target + '?web='));
    }
    set(vm) {
        if (typeof vm !== 'boolean' || this.busy || (vm && process.env.DSH_SUITE_NOCA === 'off'))
            throw Error('invalid-mode');
        mkdirSync(dirname(this.file), { recursive: true });
        const tmp = this.file + '.' + randomUUID();
        writeFileSync(tmp, JSON.stringify({ vm }), { flag: 'wx', mode: 0o600 });
        renameSync(tmp, this.file);
        this.vm = vm;
        this.result = empty('idle');
        if (vm)
            this.check(true);
    }
    check(repair = false) {
        if (!this.vm || this.busy || process.env.DSH_SUITE_NOCA === 'off')
            return;
        this.busy = true;
        const step = (name) => { this.result = empty(name); };
        step('checking');
        void (repair ? this.prepare(step) : nocaReadiness()).then(result => { this.result = result; }, () => step('install-error')).finally(() => { this.busy = false; });
    }
}
