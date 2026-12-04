import type { Wallet } from '../wallet/types';

// "Getting started": a short checklist that rewards understanding the app, never
// trading more. The Demo account counts as step 1, so a new user starts at 1 of 4.
// Only the first Demo trade counts; nothing here ever counts trades.

export type SetupStepId = 'demo' | 'review' | 'trade' | 'login';
/** Steps the person earns by doing them (the Demo step is done once the account opens). */
export type EarnedStep = Exclude<SetupStepId, 'demo'>;

export type SetupStep = {
  id: SetupStepId;
  title: string;
  detail: string;
  done: boolean;
  /** False when the step can't be done here yet (login on a phone without the phone build). */
  available: boolean;
};

export type SetupProgress = {
  steps: SetupStep[];
  /** Available steps that are done. */
  done: number;
  /** Available steps. */
  total: number;
  /** The first available step not done yet; null when all are. */
  next: SetupStep | null;
  complete: boolean;
};

export function setupSteps({
  demoReady,
  earned,
  wallet,
}: {
  demoReady: boolean;
  earned: readonly EarnedStep[];
  wallet: Wallet['status'];
}): SetupProgress {
  const has = (id: EarnedStep) => earned.includes(id);
  const loginLater = wallet === 'unavailable' && !has('login');
  const steps: SetupStep[] = [
    { id: 'demo', title: 'Demo account ready', detail: 'Pretend money, kept on this device', done: demoReady, available: true },
    { id: 'review', title: 'Review a signal', detail: 'Approve or skip the sample signal', done: has('review'), available: true },
    { id: 'trade', title: 'Make one Demo trade', detail: 'Pretend money, live prices', done: has('trade'), available: true },
    {
      id: 'login',
      title: 'Log in to see your wallet',
      detail: loginLater ? 'Comes with the phone app' : 'Email only. Test money on Base Sepolia',
      done: has('login') || wallet === 'in',
      available: !loginLater,
    },
  ];
  const counted = steps.filter((s) => s.available);
  const done = counted.filter((s) => s.done).length;
  return { steps, done, total: counted.length, next: counted.find((s) => !s.done) ?? null, complete: done === counted.length };
}
