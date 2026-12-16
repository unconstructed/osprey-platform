import * as api from '../../api/client';
import { POLL, useApi } from '../../api/hooks';
import { Empty } from '../../components/ui';
import { stocksElsewhereText, stocksPlace, type StocksPlace } from '../../lib/realMoney';
import { useSession } from '../../state/session';

// Where the owner's stock screens show (lib/realMoney.ts stocksPlace): real-money stocks under Real money, paper
// stocks under Demo, so the top switch always tells the truth about the money below it. Everyone else: unchanged.

/** Where the stock screens go now. Fetches the owner's stock switch (GET /stocks/real-money); nothing for anyone else. */
export function useStocksPlace(): { place: StocksPlace; failed: boolean } {
  const { mode, owner } = useSession();
  const q = useApi(owner || mode === 'real' ? 'realMoney' : null, api.getRealMoney, { pollMs: POLL.account });
  return { place: stocksPlace({ mode, owner, stocks: q.data }), failed: !!q.error && !q.data };
}

/** Instead of a stock screen whose money is under the other mode: where it is, and a button there. */
export function StocksElsewhere({ place, failed }: { place: Exclude<StocksPlace, 'here'>; failed: boolean }) {
  const { setMode } = useSession();
  const t = stocksElsewhereText(place, failed);
  const go = t.go;
  return (
    <Empty
      title={t.title}
      body={t.body}
      action={go ? { label: go === 'real' ? 'Go to Real money' : 'Go to Demo', onPress: () => setMode(go), variant: 'secondary' } : undefined}
    />
  );
}
