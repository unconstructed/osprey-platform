import type { RiskLevel, RiskLevelId } from '@osprey/shared';
import { useState } from 'react';

import * as api from '../../api/client';
import { useRun, type ApiKey } from '../../api/hooks';
import { haptics } from '../../lib/haptics';
import { useSession } from '../../state/session';
import { isAboveLevel, LEVEL_NAMES } from './logic';

const AFTER_CHANGE: ApiKey[] = ['me', 'permission', 'activity', 'strategies', 'strategy'];

/**
 * Picking a risk level in two steps (owner, 2026-12-05): move the slider (or choose a card) to pick one, then
 * Confirm to switch. Nothing changes until Confirm, and raising your level says what that means first.
 */
export function useLevelPick() {
  const { me } = useSession();
  const { run, busy } = useRun();
  const [picked, setPicked] = useState<RiskLevelId | null>(null);
  const mine = me.riskLevel;
  const at = picked ?? mine;
  const raising = isAboveLevel(at, mine);
  const confirm = async () => {
    const done = await run(() => api.setRiskLevel(at, raising), { invalidates: AFTER_CHANGE, success: `Your level is now ${LEVEL_NAMES[at]}` });
    if (!done) return;
    haptics.success();
    setPicked(null);
  };
  return { mine, at, changed: at !== mine, raising, busy, pick: (id: RiskLevelId) => setPicked(id === mine ? null : id), cancel: () => setPicked(null), confirm };
}

/** What raising to a level means, said before Confirm. */
export function raiseText(level: Pick<RiskLevel, 'name' | 'minCashPct' | 'maxCoinPct' | 'drawdownBudgetPct'>): string {
  return `${level.name} means bigger swings in value: down to ${level.minCashPct}% cash, up to ${level.maxCoinPct}% in one coin, and a fall of up to ${level.drawdownBudgetPct}% from its best is to be expected.`;
}
