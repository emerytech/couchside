/** The first-party panel has its own signed updater. It never takes a store ID, URL or plugin name. */
import { compareSemver } from './deckyPlugins.ts';
import type { DeckyPluginsList } from './api';

export type PanelJob = {
  id: string;
  version: string;
  phase: string;
  done: boolean;
  ok: boolean;
  error?: string | null;
  restart_required?: boolean;
};
export type PanelStatus = {
  installed: string | null;
  pin_required: boolean;
  busy: boolean;
  blocked?: string;
  latest?: string;
  job?: PanelJob | null;
};
export type PanelCommand =
  | { action: 'check' }
  | { action: 'start'; version: string }
  | { action: 'confirm'; session: string; pin: string }
  | { action: 'cancel'; session: string };
export type PanelReply =
  | { ok: false; error: string; retry_pin?: boolean }
  | { ok: true; latest: string; available: boolean; repair?: boolean }
  | { ok: true; session: string; version: string }
  | { ok: true; job_id: string; version: string }
  | { ok: true };

export type PanelStep =
  | { kind: 'idle'; message?: string }
  | { kind: 'error'; message: string }
  | { kind: 'offer'; version: string; repair?: true }
  | { kind: 'pin'; version: string; repair?: true; session: string; expires: number; message?: string }
  | { kind: 'waiting'; id: string; version: string }
  | { kind: 'restart'; version: string };

export const CERTIFICATE_FIX = '0.2.111';
export const PANEL_ZIP = 'https://github.com/emerytech/couchside-decky/releases/download/v' + CERTIFICATE_FIX + '/Couchside.zip';
type PanelProbe = { legacy: false; status: PanelStatus } | { legacy: true; installed: string | null; canRepair: boolean };

// A 404 can mean an older service, a non-Linux device or no Steam. Read the
// local inventory and fail closed on ambiguous versions and unknown flags.
export async function panelProbe(
  readStatus: () => Promise<PanelStatus | null>,
  readPlugins: () => Promise<DeckyPluginsList | null>,
): Promise<PanelProbe | null> {
  const status = await readStatus();
  if (status !== null) return { legacy: false, status };
  const list = await readPlugins();
  if (!list?.available || !Array.isArray(list.plugins)) return null;
  const matches = list.plugins.filter(p => p.name === 'Couchside');
  if (matches.length !== 1 || matches[0].protected !== true) return null;
  const plugin = matches[0];
  const installed = typeof plugin.version === 'string' ? plugin.version : null;
  const canRepair = plugin.folder === 'Couchside' && plugin.root === true &&
    list.flags_available === true && plugin.disabled === false && plugin.frozen === false &&
    /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(installed ?? '') &&
    compareSemver(installed, CERTIFICATE_FIX) === -1;
  return { legacy: true, installed, canRepair };
}

export function panelReply(
  command: PanelCommand, result: PanelReply, installed: string, step: PanelStep, now = Date.now(),
): PanelStep {
  const invalid: PanelStep = { kind: 'error', message: 'Couldn’t verify the update response. Check again.' };
  if (result?.ok === false) {
    const message = (typeof result.error === 'string' && result.error) || 'The device refused this request.';
    if (command.action === 'confirm' && result.retry_pin && step.kind === 'pin' && step.expires > now) {
      return { ...step, message };
    }
    return { kind: 'error', message };
  }
  if (result?.ok !== true) return invalid;
  if (command.action === 'cancel') return { kind: 'idle' };
  if (command.action === 'check') {
    if (!('latest' in result)) return invalid;
    const order = compareSemver(result.latest, installed);
    if (result.repair === true) {
      return order === 0 && result.latest === installed && result.available === true
        ? { kind: 'offer', version: installed, repair: true } : invalid;
    }
    if (order === 1 && result.available === true) return { kind: 'offer', version: result.latest };
    if (order !== null && order <= 0 && result.available === false) {
      return { kind: 'idle', message: 'Your Couchside plugin is up to date.' };
    }
    return invalid;
  }
  if (step.kind !== 'offer' && step.kind !== 'pin') return invalid;
  if (command.action === 'start') {
    if (step.kind !== 'offer' || command.version !== step.version) return invalid;
  } else if (step.kind !== 'pin' || command.session !== step.session) return invalid;
  if (!('version' in result) || result.version !== step.version ||
      (step.repair ? installed !== step.version : compareSemver(step.version, installed) !== 1)) return invalid;
  if (command.action === 'start' && 'session' in result && typeof result.session === 'string' && result.session) {
    return { kind: 'pin', version: step.version, ...(step.repair ? { repair: true } : {}),
      session: result.session, expires: now + 120_000 };
  }
  if ('job_id' in result && typeof result.job_id === 'string' && result.job_id) {
    return { kind: 'waiting', id: result.job_id, version: result.version };
  }
  return invalid;
}

/** Neither a previous job's success nor a matching version alone confirms this request. */
export function panelCompletion(target: Pick<PanelJob, 'id' | 'version'>, status: PanelStatus): PanelStep | null {
  const job = status.job;
  if (!job || job.id !== target.id || job.done !== true) return null;
  if (job.ok !== true) return { kind: 'error', message: job.error || 'The plugin update failed. Check again.' };
  if (job.version !== target.version || status.installed !== target.version) {
    return { kind: 'error', message: 'Couldn’t confirm the installed plugin version. Check again.' };
  }
  return job.restart_required
    ? { kind: 'restart', version: target.version }
    : { kind: 'idle', message: 'Updated to ' + target.version + '.' };
}
