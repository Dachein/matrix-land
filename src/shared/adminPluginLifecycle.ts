export type PluginAction = 'enable' | 'disable' | 'install' | 'remove';
export type PluginOperation = 'toggle' | 'install' | 'remove';
export type PluginState = { installed: boolean; enabled: boolean };

type PluginCommand = {
  action: PluginAction;
  baseRevision: number;
  pluginVersion: string;
  reason: string;
};

export function parsePluginCommand(value: unknown): PluginCommand | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(key => !['enabled', 'operation', 'baseRevision', 'pluginVersion', 'reason'].includes(key))) return;
  if (typeof input.baseRevision !== 'number' || !Number.isSafeInteger(input.baseRevision)
    || input.baseRevision < 0 || input.baseRevision >= Number.MAX_SAFE_INTEGER
    || typeof input.pluginVersion !== 'string' || typeof input.reason !== 'string'
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input.reason)) return;
  const reason = input.reason.trim();
  if (!reason || reason.length > 500) return;

  let action: PluginAction;
  if ('operation' in input) {
    if ('enabled' in input || (input.operation !== 'install' && input.operation !== 'remove')) return;
    action = input.operation;
  } else {
    if (typeof input.enabled !== 'boolean') return;
    action = input.enabled ? 'enable' : 'disable';
  }
  return { action, baseRevision: input.baseRevision, pluginVersion: input.pluginVersion, reason };
}

export function pluginOperation(action: PluginAction): PluginOperation {
  return action === 'install' || action === 'remove' ? action : 'toggle';
}

export function requestedPluginState(action: PluginAction): PluginState {
  return { installed: action !== 'remove', enabled: action === 'enable' };
}

export function canApplyPluginAction(current: PluginState, action: PluginAction): boolean {
  switch (action) {
    case 'install': return !current.installed;
    case 'remove': return current.installed;
    case 'enable': return current.installed && !current.enabled;
    case 'disable': return current.installed && current.enabled;
  }
}
