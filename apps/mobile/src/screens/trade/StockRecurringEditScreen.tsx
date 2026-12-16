import type { StockRecurringBuy } from '@osprey/shared';
import { useId, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun, useStockAccount } from '../../api/hooks';
import { SearchField } from '../../components/Field';
import { ScreenFrame } from '../../components/ScreenFrame';
import { AmountField, Button, Card, Choice, Empty, Loaded, RealMoneyNote, Section, Skeleton } from '../../components/ui';
import { checkAmount } from '../../lib/format';
import { isReal } from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { color, text } from '../../theme';
import { PermissionNote } from './RecurringEditScreen';
import { STOCK_RECURRING_CHANGES } from './StockRecurringScreen';
import {
  describeStockBuy,
  describeStockSchedule,
  MARKET_DAYS_SHORT,
  newStockDraft,
  STOCK_EVERY,
  STOCK_EVERY_LABEL,
  stockDraftOf,
  toStockRequest,
  type StockRecurringDraft,
} from './stockSchedule';

const MODES = ['approve', 'auto'] as const;
const MODE_LABEL: Record<(typeof MODES)[number], string> = { approve: 'Approve each trade', auto: 'Auto-trade' };
/** Search results offered as choices. */
const SHOWN = 6;

/** Set up a recurring stock buy (no id) or change one. A new one made while real money is on buys with real money
 * for its whole life (realMoney: true); one already made keeps its account. */
export function StockRecurringEditScreen({ id }: { id?: string }) {
  const list = useApi(id ? 'stockRecurring' : null, api.getStockRecurring);
  const nav = useNav();
  const title = id ? 'Change recurring buy' : 'New recurring stock buy';
  const rb = id ? list.data?.find((r) => r.id === id) : undefined;
  if (!id || rb) return <Form title={title} existing={rb} />;
  return (
    <ScreenFrame title={title}>
      <Loaded q={list} skeleton={<Skeleton width="100%" height={240} radius={16} />}>
        {() => <Empty title="This recurring buy is gone" body="It may have been deleted." action={{ label: 'Back', onPress: nav.back }} />}
      </Loaded>
    </ScreenFrame>
  );
}

function Form({ title, existing }: { title: string; existing?: StockRecurringBuy }) {
  const nav = useNav();
  const { run, busy } = useRun();
  const searchId = useId();
  const [d, setD] = useState<StockRecurringDraft>(() => (existing ? stockDraftOf(existing) : newStockDraft()));
  const set = (patch: Partial<StockRecurringDraft>) => setD((old) => ({ ...old, ...patch }));
  const account = useStockAccount();
  const real = existing ? existing.realMoney : isReal(account.data?.owner);
  const [query, setQuery] = useState('');
  const trimmed = query.trim();
  const found = useApi(`stockSearch:${trimmed.toUpperCase()}`, () => api.searchStocks(trimmed));
  // The current pick stays among the choices, whatever the search shows.
  const symbols = [...new Set([d.symbol, ...(found.data ?? []).slice(0, SHOWN).map((s) => s.symbol)])];

  const body = toStockRequest(d);
  const amountError = checkAmount(d.amount, { min: 1 }).error;
  const save = async () => {
    if (!body) return;
    const done = await run(() => (existing ? api.updateStockRecurring(existing.id, body) : api.createStockRecurring({ ...body, realMoney: real })), {
      invalidates: STOCK_RECURRING_CHANGES,
      success: existing ? 'Recurring buy saved.' : 'Recurring buy set up.',
    });
    if (done) nav.back();
  };
  const pinned = (
    <Button
      label={existing ? 'Save changes' : 'Set up buy'}
      accessibilityLabel={existing ? 'Save changes' : 'Set up recurring stock buy'}
      variant="primary"
      onPress={() => void save()}
      loading={busy}
      disabledReason={amountError ?? (body ? null : 'Enter an amount.')}
    />
  );

  return (
    <ScreenFrame title={title} pinned={pinned}>
      <Section n="01" title="What to buy">
        {real ? (
          <RealMoneyNote
            body={existing ? 'This recurring buy uses real dollars in your Alpaca account.' : 'Real money is on: this recurring buy will use real dollars in your Alpaca account for as long as it runs.'}
            style={styles.gapBelow}
          />
        ) : null}
        <Card padded>
          <SearchField label="Find a stock or fund" nativeID={`recurring${searchId}`} value={query} onChangeText={setQuery} placeholder="Like VOO or Apple" />
          <View style={styles.gap16}>
            <Choice label="Buy" options={symbols} value={d.symbol} onChange={(symbol) => set({ symbol })} />
          </View>
          <View style={styles.gap16}>
            <AmountField label="Amount each time" value={d.amount} onChange={(t) => set({ amount: t })} min={1} hint="From your free stock cash." />
          </View>
        </Card>
      </Section>

      <Section n="02" title="When">
        <Card padded>
          <Choice label="Every" options={STOCK_EVERY} value={d.every} onChange={(every) => set({ every })} format={(e) => STOCK_EVERY_LABEL[e]} />
          {d.every === 'week' ? (
            <View style={styles.gap16}>
              <Choice label="Day" options={[0, 1, 2, 3, 4]} value={d.weekday} onChange={(weekday) => set({ weekday })} format={(w) => MARKET_DAYS_SHORT[w]} />
            </View>
          ) : null}
          <Text style={[text.body, styles.ink, styles.gap16]}>
            {`${body ? `${describeStockBuy(body)}: ` : ''}${describeStockSchedule({ every: d.every, weekday: d.weekday })}.`}
          </Text>
        </Card>
      </Section>

      <Section n="03" title="How it trades">
        <Card padded>
          <Choice options={MODES} value={d.mode} onChange={(mode) => set({ mode })} format={(m) => MODE_LABEL[m]} />
          <Text style={[text.fine, styles.gap8]}>
            {d.mode === 'approve' ? 'Each run waits for your OK until the market closes.' : 'Each run buys on its own.'}
          </Text>
          {d.mode === 'auto' ? <PermissionNote /> : null}
        </Card>
      </Section>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  gapBelow: { marginBottom: 8 },
  ink: { color: color.ink },
});
