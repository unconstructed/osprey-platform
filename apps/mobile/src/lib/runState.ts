import type { Permission, TradeCoin } from '@osprey/shared';

// Whether something that trades on its own (a strategy, a rule, a recurring buy, the mix) can trade right now: its
// own pause, Pause everything (or a loss limit), or Auto-trade without the auto-trading permission that covers its
// coins. Every screen that shows one says the same. Pure, for tests.

export type RunState = 'running' | 'paused' | 'pausedAll' | 'needsPermission';

export type Runnable = {
  status: 'active' | 'paused';
  mode: 'auto' | 'approve';
  /** The coins it buys (for the permission's coins). */
  coins?: readonly TradeCoin[];
};

type PermissionView = Pick<Permission, 'status' | 'allowedCoins'>;

/** Coins `item` buys that the permission doesn't cover (all of them when there is no active permission). */
function uncovered(item: Runnable, permission: PermissionView): readonly TradeCoin[] {
  const coins = item.coins ?? [];
  return permission.status !== 'active' ? coins : coins.filter((c) => !permission.allowedCoins.includes(c));
}

/** `paused`: Pause everything or a loss limit (Me.pause.paused). `permission` undefined while it loads. */
export function runState(item: Runnable, paused: boolean, permission: PermissionView | undefined): RunState {
  if (item.status === 'paused') return 'paused';
  if (paused) return 'pausedAll';
  if (item.mode === 'auto' && permission && (permission.status !== 'active' || uncovered(item, permission).length > 0)) {
    return 'needsPermission';
  }
  return 'running';
}

/**
 * "Running", "Paused", "Paused with everything", "Blocked: needs the auto-trading permission". With an older permission
 * that covers only some of its coins it is "Partly blocked": each coin is checked on its own, so the rest still trade.
 */
export function runText(item: Runnable, paused: boolean, permission: PermissionView | undefined, pausedText = 'Paused'): string {
  const state = runState(item, paused, permission);
  if (state === 'paused') return pausedText;
  if (state === 'pausedAll') return 'Paused with everything';
  if (state === 'running') return 'Running';
  const missing = permission?.status === 'active' ? uncovered(item, permission) : [];
  if (!missing.length) return 'Blocked: Auto-trade needs the auto-trading permission';
  const partly = (item.coins ?? []).length > missing.length;
  return `${partly ? 'Partly blocked' : 'Blocked'}: the auto-trading permission doesn't cover ${missing.join(', ')}`;
}

/** True when any of `items` is blocked for want of the permission: the screen offers to turn it on. */
export function anyNeedsPermission(items: readonly Runnable[], paused: boolean, permission: PermissionView | undefined): boolean {
  return items.some((i) => runState(i, paused, permission) === 'needsPermission');
}
