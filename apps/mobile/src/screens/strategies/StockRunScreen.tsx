import type { StockSubscription } from '@osprey/shared';
import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useRun, useStockMixes, useStockRebalances, useStockSubscriptions, type ApiKey } from '../../api/hooks';
import { RebalanceCard } from '../../components/RebalanceCard';
import { SavedBar, UndoSaveBar, useSavedFlash } from '../../components/SavedBar';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, ConfirmSheet, Details, Empty, Led, Loaded, ModeBadge, MoneyText, RealMoneyBadge, Row, Section, StaleNote } from '../../components/ui';
import { formatPct, formatSignedUsd, formatUsd, readsAsLoss } from '../../lib/format';
import { accountWords, isReal } from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { useRebalanceActions } from '../home/useRebalanceActions';
import { sharesText } from '../trade/stocks';
import { formatDay, nameChange } from './logic';
import { StockRunMoney } from './MoneyCard';
import { MixBar, MODE_NAMES, shared } from './parts';
import { ValueSkeleton } from './skeletons';
import { holdingsPreview, lossLimitText, oldVersionNote, OWN_STOCKS_NAME, runStatusText, stockMixDoes } from './stockMixes';
import { NameTile } from './tiles';
import { WhatItDoes } from './WhatItDoes';

const AFTER_CHANGE: ApiKey[] = ['stockSubscriptions', 'stockRebalances', 'stocks', 'activity', 'inbox'];

/** A stock mix you run: its value and money, what it holds now against its target, a rebalance waiting for you, Pause and Stop.
 * Your own can be renamed. One on the real-money account says REAL MONEY by its value. */
export function StockRunScreen({ id }: { id: string }) {
  const nav = useNav();
  const runs = useStockSubscriptions();
  const found = runs.data?.find((r) => r.id === id);
  if (found) return <Running run={found} stale={runs.error} />;
  return (
    <ScreenFrame title="Your stock mix">
      <Loaded q={runs} label="Loading your stock mix" skeleton={<ValueSkeleton />}>
        {() => <Empty title="We can’t find this mix" body="It may have stopped a while ago. Your stock mixes are under Strategies." action={{ label: 'Back', onPress: nav.back }} />}
      </Loaded>
    </ScreenFrame>
  );
}

function Running({ run, stale }: { run: StockSubscription; stale?: { message: string } }) {
  const { me } = useSession();
  const { run: call, busy } = useRun();
  const [stopping, setStopping] = useState(false);
  const givenName = run.name === OWN_STOCKS_NAME ? '' : run.name; // your own mix's, once you name it
  const [named, setNamed] = useState(givenName);
  const rename = run.own ? nameChange(named, run.name, OWN_STOCKS_NAME) : null;
  const [saved, flash] = useSavedFlash();
  const rebalances = useStockRebalances();
  const mixes = useStockMixes();
  const mix = mixes.data?.find((m) => m.slug === run.mix);
  const oldNote = oldVersionNote(run, mix);
  const mine = useMemo(() => rebalances.data?.filter((r) => r.subscriptionId === run.id) ?? [], [rebalances.data, run.id]);
  const waiting = useMemo(() => mine.filter((r) => r.status === 'waiting'), [mine]);
  const actions = useRebalanceActions(waiting, me.accountId);
  const placing = mine.some((r) => r.status === 'placing');
  const stopped = run.status === 'stopped';
  const paused = run.status === 'paused';
  const real = isReal(run.owner);
  const status = runStatusText(run, { allPaused: me.pause.paused, placing });
  const value = run.valueUsd;
  const change = value !== null ? formatSignedUsd(value - run.allocationUsd) : null;
  const card = actions.cards[0];
  const now = holdingsPreview(run.holdings.map((h) => ({ symbol: h.symbol, pct: h.nowPct })), 'Now');
  const target = holdingsPreview(run.holdings.map((h) => ({ symbol: h.symbol, pct: h.targetPct })), 'Target');

  const setPaused = (p: boolean) => call(() => api.updateStockMix(run.id, { paused: p }), { invalidates: AFTER_CHANGE, success: p ? 'Paused' : 'Running again' });
  async function saveName(name: string) {
    if (await call(() => api.updateStockMix(run.id, { name }), { invalidates: AFTER_CHANGE })) flash();
  }
  async function stop() {
    await call(() => api.stopStockMix(run.id), { invalidates: AFTER_CHANGE, success: `${run.name} stopped. Nothing was sold.` });
    setStopping(false);
  }

  const pinned = saved ? <SavedBar label="Changes saved" /> : rename !== null ? <UndoSaveBar onUndo={() => setNamed(givenName)} onSave={() => void saveName(rename)} busy={busy} problem={null} /> : undefined;

  return (
    <ScreenFrame title={run.name} pinned={pinned}>
      {stale ? <StaleNote error={stale} /> : null}
      <Section n="01" title="Value" meta={real ? <RealMoneyBadge /> : undefined}>
        <Card padded>
          <View style={shared.between}>
            <View style={[shared.head, shared.grow]}>
              <Led on={!stopped && !paused && !me.pause.paused} tint={color.accent} />
              <Text style={[text.label, shared.grow]}>{status}</Text>
            </View>
            {stopped ? null : <ModeBadge mode={run.mode} />}
          </View>
          {stopped ? (
            <Text style={[text.heading, shared.gap12]}>Stopped</Text>
          ) : value !== null ? (
            <MoneyText value={value} format={formatUsd} style={[text.cash, shared.gap12]} />
          ) : (
            <Text style={[text.heading, shared.gap12]}>No price right now</Text>
          )}
          {!stopped ? (
            <Text style={[text.readout, shared.gap4]}>
              {change !== null ? (
                <>
                  <Text style={readsAsLoss(change) ? shared.loss : shared.ink}>{change}</Text>
                  {` on the ${formatUsd(run.allocationUsd)} you put in`}
                </>
              ) : (
                `${formatUsd(run.allocationUsd)} kept for it`
              )}
            </Text>
          ) : null}
          <Text style={[text.fine, shared.gap12]}>
            {[`Since ${formatDay(run.createdAt)}`, run.lastRebalanceAt && run.lastRebalanceWhy ? `last rebalance: ${run.lastRebalanceWhy}, ${formatDay(run.lastRebalanceAt)}` : null]
              .filter(Boolean)
              .join(' · ')}
          </Text>
          {stopped ? (
            <Text style={[text.body, shared.gap8, shared.ink]}>{`Nothing was sold: its shares stay in ${accountWords(run.owner)} and are yours to sell by hand.`}</Text>
          ) : null}
        </Card>
      </Section>

      {!stopped ? (
        <Section n="02" title="Money">
          <StockRunMoney run={run} />
        </Section>
      ) : null}

      {!stopped ? (
        <WhatItDoes
          summary={stockMixDoes(run.holdings.map((h) => ({ symbol: h.symbol, pct: h.targetPct, part: mix?.holdings.find((m) => m.symbol === h.symbol)?.part })), run.settings)}
          picture={
            <>
              <MixBar dark preview={now} tints={now.tints} />
              <MixBar dark preview={target} tints={target.tints} style={shared.gap12} />
            </>
          }
          style={shared.gap24}
        />
      ) : null}

      {!stopped ? (
        <Section n="03" title="Holdings">
          <Card style={styles.clip}>
            {run.holdings.map((h, i) => (
              <Row
                key={h.symbol}
                first={i === 0}
                label={h.name}
                detail={`${sharesText(h.qty)} ${h.symbol} · now ${h.nowPct !== null ? formatPct(h.nowPct, 1) : '—'} · target ${formatPct(h.targetPct, 1)}`}
                value={h.valueUsd !== null ? formatUsd(h.valueUsd) : '—'}
              />
            ))}
            <Row label="Cash" detail="Its own stock cash, for its next buys" value={formatUsd(run.cashUsd)} />
          </Card>
        </Section>
      ) : null}

      {card ? (
        <Section n="04" title="Waiting for you">
          <RebalanceCard
            rebalance={card.rebalance}
            outcome={card.outcome}
            paused={me.pause.paused}
            busy={!!actions.busy[card.rebalance.id]}
            note={actions.notes[card.rebalance.id]}
            onApprove={() => void actions.approve(card.rebalance)}
            onSkip={() => void actions.skip(card.rebalance)}
            onDismiss={() => actions.dismiss(card.rebalance.id)}
          />
        </Section>
      ) : null}

      <Section n={stopped ? '02' : card ? '05' : '04'} title="How it runs">
        {run.own && !stopped ? <NameTile value={named} onChange={setNamed} unnamed={OWN_STOCKS_NAME} /> : null}
        <Card style={styles.clip}>
          <Row first label="How it trades" value={MODE_NAMES[run.mode]} />
          <Row label="Loss limit" detail={lossLimitText(run.lossLimitPct)} value={formatPct(run.lossLimitPct)} />
          <Row label="Runs in" value={run.ownerName} />
        </Card>
        {oldNote ? <Text style={[text.fine, shared.gap8]}>{oldNote}</Text> : null}
      </Section>

      {!stopped ? (
        <Section n={card ? '06' : '05'} title="Pause or stop">
          <Card padded>
            <Text style={text.body}>{paused ? 'Resume to let it rebalance again.' : 'Pause stops its rebalances; what it holds stays put.'}</Text>
            <Details label="What happens">
              <Text style={text.fine}>
                {paused
                  ? 'Its loss limit starts again from its value when you resume, and it checks its mix in the next trading window.'
                  : 'A rebalance waiting for your OK is skipped. Its shares keep rising and falling with prices until you resume.'}
              </Text>
            </Details>
            <Button label={paused ? 'Resume' : 'Pause'} icon={paused ? 'play' : 'pause'} variant="secondary" onPress={() => void setPaused(!paused)} loading={busy && !stopping} style={shared.gap16} />
            <Button label="Stop" accessibilityLabel={`Stop ${run.name}`} variant="danger" onPress={() => setStopping(true)} style={shared.gap16} />
          </Card>
        </Section>
      ) : null}

      <ConfirmSheet
        visible={stopping}
        title={`Stop ${run.name}?`}
        body={`Nothing is sold: its shares stay in ${accountWords(run.owner)} and become yours to sell by hand.`}
        confirmLabel="Stop it"
        cancelLabel="Keep it running"
        danger
        busy={busy}
        onCancel={() => setStopping(false)}
        onConfirm={() => void stop()}
      />
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
});
