import type { HoldMix, HoldMixPreview, RiskLevel, SubmitResult } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { POLL, useApi, usePendingApprovals, useRun, type ApiKey } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Choice, ConfirmSheet, Led, Loaded, Meta, PLACEHOLDER_NOTE, PlaceholderBadge, Row, Section, Toggle } from '../../components/ui';
import { formatPct, formatUsd, formatWhen } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import {
  capLabel,
  cryptoOptions,
  draftOfMix,
  fitSplit,
  mixChanged,
  outsideBandText,
  rebalanceNowCapText,
  resetLabel,
  splitOptions,
  targetsOf,
  type MixDraft,
  type MixLimits,
} from './mix';
import { describeFill } from './tradeMath';

// Hold this mix: the free pool held as a crypto share, split BTC / ETH, the rest cash. The customer's own mix, not
// our strategy. Preview (POST /hold-mix/preview) shows current vs target and the trades a rebalance would make.

const BANDS = [30, 50] as const;
const RESETS = [null, 90, 180, 365] as const;
const MODES = ['approve', 'auto'] as const;
const MODE_LABEL: Record<(typeof MODES)[number], string> = { approve: 'Approve each trade', auto: 'Auto-trade' };
const DEFAULT_CAPS: HoldMix['capPer30d'][] = [1, 2, 4, 8, null];

/** What saving or rebalancing the mix changes. */
const MIX_CHANGES: ApiKey[] = ['holdMix', 'account', 'activity', 'approvals', 'inbox', 'history'];

export function HoldMixScreen() {
  const mix = useApi('holdMix', api.getHoldMix);
  const levels = useApi('riskLevels', api.getRiskLevels);
  return (
    <ScreenFrame title="Hold this mix">
      <Loaded q={mix} label="Loading your mix">
        {(m) => <Loaded q={levels}>{(lv) => <MixForm saved={m} levels={lv} />}</Loaded>}
      </Loaded>
    </ScreenFrame>
  );
}

function MixForm({ saved, levels }: { saved: HoldMix; levels: RiskLevel[] }) {
  const { me } = useSession();
  const steady = levels.find((l) => l.id === 'steady');
  const limits: MixLimits = { minCashPct: steady?.minCashPct ?? 20, maxCoinPct: steady?.maxCoinPct ?? 60 };
  const caps = (steady?.holdMixCapChoices ?? DEFAULT_CAPS) as HoldMix['capPer30d'][];
  const levelName = (id: string) => levels.find((l) => l.id === id)?.name ?? id;

  const [d, setD] = useState<MixDraft>(() => draftOfMix(saved));
  const set = (patch: Partial<MixDraft>) => setD((old) => ({ ...old, ...patch }));
  const dirty = mixChanged(d, saved);
  const { run, busy } = useRun();
  const [confirming, setConfirming] = useState(false);
  const [results, setResults] = useState<SubmitResult[] | null>(null);
  const [toggling, setToggling] = useState(false);

  const previewKey = `holdMix:preview:${d.cryptoSharePct}:${d.btcSplitPct}:${d.bandPct}` as const;
  // Follows the live prices, like the prices themselves.
  const preview = useApi(previewKey, () => api.previewHoldMix({ cryptoSharePct: d.cryptoSharePct, btcSplitPct: d.btcSplitPct, bandPct: d.bandPct }), {
    pollMs: POLL.prices,
  });
  const target = targetsOf(d.cryptoSharePct, d.btcSplitPct);
  const label = preview.data?.label ?? saved.label;

  const setEnabled = async (enabled: boolean) => {
    setToggling(true);
    await run(() => api.saveHoldMix({ enabled }), { invalidates: MIX_CHANGES, success: enabled ? 'Your mix is on.' : 'Your mix is off.' });
    setToggling(false);
  };
  const save = () => void run(() => api.saveHoldMix(d), { invalidates: MIX_CHANGES, success: 'Mix saved.' });
  const rebalance = async () => {
    const r = await run(() => api.rebalanceHoldMix(), { invalidates: MIX_CHANGES });
    setConfirming(false);
    if (r) setResults(r.results);
  };

  return (
    <>
      <Section n="01" title="Your mix" meta={<Meta led={<Led on={saved.enabled} />}>{saved.enabled ? 'On' : 'Off'}</Meta>}>
        <Card padded>
          <Toggle
            label="Hold this mix"
            value={saved.enabled}
            onChange={(v) => void setEnabled(v)}
            disabled={toggling}
            hint={saved.enabled ? `Checked every 5 minutes, using your saved mix (${MODE_LABEL[saved.mode]}).` : 'Off: nothing trades on its own.'}
          />
          <Text style={[text.body, styles.gap8]}>
            Your own mix of Bitcoin, Ethereum and cash, kept with your free money (not what your strategies hold). Not our strategy, and no claim it beats anything.
          </Text>
          <Text style={[text.fine, styles.gap8]}>
            {`Last rebalance: ${saved.lastRebalanceAt ? formatWhen(saved.lastRebalanceAt) : 'never'} · next allowed: ${saved.nextAllowedAt ? formatWhen(saved.nextAllowedAt) : 'any time'}`}
          </Text>
        </Card>
        {me.pause.paused ? (
          <Text style={[text.fine, styles.gap8, styles.loss]}>{"Pause everything is on, so your mix doesn't trade on its own until you resume in Account."}</Text>
        ) : null}
        <WaitingRow />
      </Section>

      <Section n="02" title="The mix" meta={<PlaceholderBadge />}>
        <Card padded>
          <Choice
            label="Crypto share"
            options={cryptoOptions(limits)}
            value={d.cryptoSharePct}
            unit="%"
            onChange={(c) => set({ cryptoSharePct: c, btcSplitPct: fitSplit(c, d.btcSplitPct, limits) })}
          />
          <Text style={[text.fine, styles.gap4]}>{`The rest stays cash. At least ${limits.minCashPct}% cash, Steady's limit.`}</Text>
          <View style={styles.gap16}>
            <Choice
              label="Bitcoin / Ethereum split"
              options={splitOptions(d.cryptoSharePct, limits)}
              value={d.btcSplitPct}
              onChange={(s) => set({ btcSplitPct: s })}
              format={(s) => `${s}/${100 - s}`}
            />
          </View>
          <Text style={[text.fine, styles.gap4]}>{`At most ${limits.maxCoinPct}% in one coin, so some splits aren't offered at a high crypto share.`}</Text>
          <Text style={[text.heading, styles.gap16]}>{`${formatPct(target.BTC, 1)} BTC · ${formatPct(target.ETH, 1)} ETH · ${formatPct(target.USDC, 1)} cash`}</Text>
          <View style={[styles.line, styles.gap16]}>
            <Text style={text.name}>{`Label: ${levelName(label)}`}</Text>
            <PlaceholderBadge />
          </View>
          <Text style={[text.fine, styles.gap4]}>{`${PLACEHOLDER_NOTE}: set from the crypto share until the lab's backtest decides it.`}</Text>
          <Text style={[text.name, styles.gap8]}>Worst fall: not available yet</Text>
        </Card>
      </Section>

      <Section n="03" title="Rebalancing">
        <Card padded>
          <Choice label="Band" options={BANDS} value={d.bandPct} unit="%" onChange={(bandPct) => set({ bandPct })} />
          <Text style={[text.fine, styles.gap4]}>{bandHint(target.BTC, d.bandPct)}</Text>
          <View style={styles.gap16}>
            <Choice label="At most" options={caps} value={d.capPer30d} onChange={(capPer30d) => set({ capPer30d })} format={capLabel} />
          </View>
          <Text style={[text.fine, styles.gap4]}>{"Rebalances in 30 days. Trades that fix Steady's limits don't count."}</Text>
          <View style={styles.gap16}>
            <Choice label="Reset to the target every" options={RESETS} value={d.resetDays} onChange={(resetDays) => set({ resetDays })} format={resetLabel} />
          </View>
          <View style={styles.gap16}>
            <Choice label="How it trades" options={MODES} value={d.mode} onChange={(mode) => set({ mode })} format={(m) => MODE_LABEL[m]} />
          </View>
          <Text style={[text.fine, styles.gap4]}>
            {d.mode === 'approve' ? 'Each trade waits up to 30 minutes for your OK on Home.' : 'Trades fill on their own. Needs the auto-trading permission in Account.'}
          </Text>
          {preview.data ? (
            <Text style={[text.fine, styles.gap8]}>{`Suggested for your free money: band ${preview.data.defaults.bandPct}%, at most ${capLabel(preview.data.defaults.capPer30d)}.`}</Text>
          ) : null}
        </Card>
      </Section>

      <Section n="04" title="Preview" meta={<Meta led={<Led on={!preview.error} />}>{preview.error ? 'Not up to date' : 'Live prices'}</Meta>}>
        <Loaded q={preview} label="Working out the trades">
          {(p) => <PreviewCard p={p} saved={saved} />}
        </Loaded>
        {dirty ? <Text style={[text.fine, styles.gap8]}>This preview is for the mix above. Save it to use it.</Text> : null}
      </Section>

      <Section n="05" title="Save and rebalance">
        <Button label="Save mix" variant="primary" onPress={save} loading={busy && !confirming} disabledReason={dirty ? null : 'No changes to save.'} />
        <Button
          label="Rebalance now"
          onPress={() => setConfirming(true)}
          disabledReason={dirty ? 'Save your changes first: a rebalance uses your saved mix.' : null}
          style={styles.gap8}
        />
        {results ? <Results results={results} /> : null}
      </Section>

      <ConfirmSheet
        visible={confirming}
        title="Rebalance now?"
        body={rebalanceBody(saved, preview.data, dirty)}
        confirmLabel="Rebalance"
        busy={busy}
        onConfirm={() => void rebalance()}
        onCancel={() => setConfirming(false)}
      />
    </>
  );
}

function bandHint(btcTarget: number, band: number): string {
  if (btcTarget <= 0) return 'A coin trades back to its target when it leaves its band.';
  const lo = (btcTarget * (100 - band)) / 100;
  const hi = (btcTarget * (100 + band)) / 100;
  return `A coin trades back when it leaves its band: a ${formatPct(btcTarget, 1)} BTC target trades outside ${formatPct(lo, 1)} to ${formatPct(hi, 1)}.`;
}

function rebalanceBody(saved: HoldMix, p: HoldMixPreview | undefined, dirty: boolean): string {
  const t = targetsOf(saved.cryptoSharePct, saved.btcSplitPct);
  const back = `Back to ${formatPct(t.BTC, 1)} BTC, ${formatPct(t.ETH, 1)} ETH and ${formatPct(t.USDC, 1)} cash, at live prices.`;
  const trades = p && !dirty ? ` About ${p.trades.length} trade${p.trades.length === 1 ? '' : 's'} and ${formatUsd(p.totalFeeUsd)} in fees.` : '';
  const how = saved.mode === 'approve' ? ' Each trade then waits for your OK on Home.' : ' Trades fill straight away.';
  const off = saved.enabled ? '' : ' This is a one-time rebalance: your mix stays off.';
  return `${back}${trades}${how}${off} ${rebalanceNowCapText(saved.capPer30d, Date.now())} Pretend money only.`;
}

function PreviewCard({ p, saved }: { p: HoldMixPreview; saved: HoldMix }) {
  // Days are all that matter here, so the time the card first showed is enough.
  const [now] = useState(() => Date.now());
  const { me } = useSession();
  const { maxPerTradeUsd } = me.limits;
  const rows: { key: 'BTC' | 'ETH' | 'USDC'; name: string }[] = [
    { key: 'BTC', name: 'Bitcoin' },
    { key: 'ETH', name: 'Ethereum' },
    { key: 'USDC', name: 'Cash' },
  ];
  return (
    <Card>
      {rows.map((r, i) => (
        <Row key={r.key} first={i === 0} label={r.name} detail={`Now ${formatPct(p.current[r.key], 1)}`} value={`Target ${formatPct(p.target[r.key], 1)}`} />
      ))}
      <View style={styles.previewFoot}>
        <View style={styles.line}>
          <Led on={p.outsideBand} tint={color.mustard} />
          <Text style={text.label}>{p.outsideBand ? 'Outside the band' : 'Inside the band'}</Text>
        </View>
        <Text style={[text.fine, styles.gap4]}>
          {p.outsideBand ? outsideBandText(saved.nextAllowedAt, saved.capPer30d, now) : 'When on, no rebalance yet: every coin is within its band.'}
        </Text>
        <Text style={[text.label, styles.gap16]}>A rebalance now would</Text>
        {p.trades.length === 0 ? (
          <Text style={[text.body, styles.gap4]}>Make no trades: you are at the target.</Text>
        ) : (
          <>
            {p.trades.map((t) => (
              <Text key={`${t.side}-${t.coin}`} style={[text.body, styles.ink, styles.gap4]}>
                {`${t.side === 'buy' ? 'Buy' : 'Sell'} ${formatUsd(t.usd)} of ${t.coin} · fee ${formatUsd(t.feeUsd)}`}
              </Text>
            ))}
            <Text style={[text.fine, styles.gap8]}>{`Fees in all: ${formatUsd(p.totalFeeUsd)} (0.3% a trade).`}</Text>
            {maxPerTradeUsd !== null && p.trades.some((t) => t.usd > maxPerTradeUsd) ? (
              <Text style={[text.fine, styles.gap8, styles.loss]}>
                {`A trade over your limit of ${formatUsd(maxPerTradeUsd, 0)} a trade is blocked. You can change the limit in Account.`}
              </Text>
            ) : null}
          </>
        )}
      </View>
    </Card>
  );
}

function Results({ results }: { results: SubmitResult[] }) {
  return (
    <Card padded style={styles.gap16}>
      <Text style={text.label}>Rebalance</Text>
      {results.length === 0 ? <Text style={[text.body, styles.gap8]}>Nothing to trade: your free money is already at the target.</Text> : null}
      {results.map((r, i) => (
        <Text key={i} style={[text.body, styles.gap8, r.status === 'blocked' || r.status === 'dropped' ? styles.loss : styles.ink]}>
          {resultText(r)}
        </Text>
      ))}
    </Card>
  );
}

function resultText(r: SubmitResult): string {
  const again = r.duplicate ? ' (already sent)' : '';
  if (r.status === 'filled' && r.fill) return `${describeFill(r.fill)}${again}`;
  if (r.status === 'pending' && r.approval) {
    const a = r.approval;
    return `Waiting for your OK on Home: ${a.side} ${formatUsd(a.usd)} of ${a.coin}.${again}`;
  }
  return `${r.status === 'blocked' ? 'Blocked' : 'Not traded'}: ${r.reason ?? 'no reason given.'}${again}`;
}

/** The mix's trades waiting for the customer's OK. */
function WaitingRow() {
  const q = usePendingApprovals();
  const nav = useNav();
  const n = q.data?.filter((a) => a.source === 'hold_mix').length ?? 0;
  if (n === 0) return null;
  return (
    <Card style={styles.gap8}>
      <Row first label={`${n} trade${n === 1 ? '' : 's'} waiting for your OK`} detail="Your mix's trades. Approve or skip them." onPress={() => nav.push({ name: 'approvals' })} />
    </Card>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  ink: { color: color.ink },
  loss: { color: color.loss },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  previewFoot: { padding: 16, borderTopWidth: 1, borderTopColor: color.line },
});
