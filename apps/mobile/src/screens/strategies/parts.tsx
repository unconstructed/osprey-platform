import { COIN_NAMES, type ActivityEntry, type ModelAccount, type Pool, type RiskLevelId, type StrategySetting, type TradeCoin } from '@osprey/shared';
import { StyleSheet, Text, View } from 'react-native';

import { Card, Choice, Led, NO_BACKTEST, PRETEND_TRADE, Row } from '../../components/ui';
import { formatOption, formatPrice, formatQty, formatUsd, formatWhen } from '../../lib/format';
import { usePrices } from '../../state/prices';
import { color, font, text } from '../../theme';
import { LEVEL_NAMES, modelRecord, type PermissionNeed } from './logic';

// Pieces the Strategies tab's screens share.

export type Mode = 'auto' | 'approve';
export const MODE_NAMES: Record<Mode, string> = { auto: 'Auto-trade', approve: 'Approve each trade' };
export const MODE_HELP: Record<Mode, string> = {
  auto: 'Trades on its own, also while the app is closed. Needs the auto-trading permission.',
  approve: 'Sends you each trade to approve or skip. Nothing trades without your yes.',
};

/** Auto-trade or Approve each trade, with one line on the one picked. */
export function ModeChoice({ value, onChange }: { value: Mode; onChange: (m: Mode) => void }) {
  return (
    <View>
      <Choice<Mode> label="How it trades" options={['auto', 'approve']} value={value} onChange={onChange} format={(m) => MODE_NAMES[m]} />
      <Text style={[text.body, styles.gap8]}>{MODE_HELP[value]}</Text>
    </View>
  );
}

/** One line on what the auto-trading permission lacks. */
export function permissionText(need: PermissionNeed): string | null {
  if (!need) return null;
  if (need.kind === 'none') return 'Auto-trade needs the auto-trading permission, and it is not on.';
  return `Your auto-trading permission doesn't cover ${need.coins.join(', ')}.`;
}

/** A small level tag: "BOLD". */
export function LevelTag({ level }: { level: RiskLevelId }) {
  return (
    <View style={styles.tag}>
      <Text style={styles.tagText}>{LEVEL_NAMES[level]}</Text>
    </View>
  );
}

/** Said when a strategy's level is above yours. */
export function AboveLevelNote({ level, mine, own = false }: { level: RiskLevelId; mine: RiskLevelId; own?: boolean }) {
  return (
    <View style={styles.warn} accessibilityRole="alert">
      <Led on tint={color.mustard} still />
      <Text style={[text.body, styles.warnText]}>
        {`Above your level: ${own ? 'this mix is' : 'a'} ${LEVEL_NAMES[level]}${own ? '' : ' strategy'}, and your level is ${LEVEL_NAMES[mine]}. Its value can swing more, and you'll be asked to confirm.`}
      </Text>
    </View>
  );
}

/** A plain list, one line per item. */
export function Lines({ items, numbered = false }: { items: readonly string[]; numbered?: boolean }) {
  return (
    <View style={styles.lines}>
      {items.map((item, i) => (
        <View key={item} style={styles.line}>
          <Text style={[text.readout, styles.bullet]}>{numbered ? String(i + 1).padStart(2, '0') : '·'}</Text>
          <Text style={[text.body, styles.grow]}>{item}</Text>
        </View>
      ))}
    </View>
  );
}

/** The model account's live record: value against its start, worst fall, since when. */
export function ModelRecordView({ ma, compact = false }: { ma: ModelAccount | null; compact?: boolean }) {
  if (!ma) {
    return (
      <View>
        <Text style={text.body}>{"The model account hasn't reported yet, so there's no live record to show."}</Text>
        {compact ? null : <Text style={[text.fine, styles.gap8]}>{NO_BACKTEST}</Text>}
      </View>
    );
  }
  const r = modelRecord(ma);
  return (
    <View>
      <View style={styles.record}>
        <View style={styles.grow}>
          <Text style={text.small}>Model account</Text>
          <Text style={[text.number, styles.gap4]}>{`${r.value} from ${formatUsd(ma.startUsd)}`}</Text>
        </View>
        <View style={styles.right}>
          <Text style={[text.number, r.down && styles.loss]}>{r.changePct}</Text>
          <Text style={[text.small, styles.gap4]}>{r.change}</Text>
        </View>
      </View>
      <Text style={[text.fine, styles.gap8]}>{`Worst fall ${r.maxFall} · since ${r.since}${compact ? '' : ` · updated ${formatWhen(ma.updatedAt)}`}`}</Text>
      <Text style={[text.fine, styles.gap4]}>{`Pretend money traded live on the default settings.${compact ? '' : ` ${NO_BACKTEST}.`}`}</Text>
    </View>
  );
}

/** A setting's steps, read-only, with its default marked. */
export function StepsView({ setting, value }: { setting: StrategySetting; value?: number }) {
  const shown = value ?? setting.default;
  return (
    <View style={styles.steps}>
      {setting.options.map((o) => (
        <View key={o} style={[styles.step, o === shown && styles.stepOn]}>
          <Text style={[styles.stepText, o === shown && styles.stepTextOn]}>{formatOption(o, setting.unit)}</Text>
        </View>
      ))}
    </View>
  );
}

/** A pool's cash and coins, valued at the latest prices. */
export function PoolRows({ pool }: { pool: Pool }) {
  const { quotes } = usePrices();
  const coins = (Object.entries(pool.qty) as [TradeCoin, number][]).filter(([, q]) => q > 0);
  return (
    <Card>
      <Row first label="Cash" detail="USDC, pretend" value={formatUsd(pool.cash)} />
      {coins.map(([coin, q]) => {
        const price = quotes[coin]?.price;
        return (
          <Row
            key={coin}
            label={`${COIN_NAMES[coin]} (${coin})`}
            detail={price ? `${formatQty(q)} ${coin} at ${formatPrice(price)}` : `${formatQty(q)} ${coin}, no price right now`}
            value={price ? formatUsd(q * price) : '—'}
          />
        );
      })}
    </Card>
  );
}

/** Trades from the activity list, newest first, each with its why. */
export function FillRows({ entries, empty }: { entries: readonly ActivityEntry[]; empty: string }) {
  if (!entries.length) {
    return (
      <Card padded>
        <Text style={text.body}>{empty}</Text>
      </Card>
    );
  }
  return (
    <Card>
      {entries.map((e, i) => (
        <Row
          key={e.id}
          first={i === 0}
          label={e.title}
          detail={[e.why, e.fill ? `${formatWhen(e.at)} · ${PRETEND_TRADE}` : formatWhen(e.at)].filter(Boolean).join('\n')}
          value={e.fill ? formatUsd(e.fill.usd) : e.amountUsd !== null ? formatUsd(e.amountUsd) : undefined}
        />
      ))}
    </Card>
  );
}

export const shared = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  gap24: { marginTop: 24 },
  grow: { flex: 1 },
  stack: { gap: 16 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  buttons: { flexDirection: 'row', gap: 8 },
  loss: { color: color.loss },
  ink: { color: color.ink },
});

const styles = StyleSheet.create({
  gap4: shared.gap4,
  gap8: shared.gap8,
  grow: shared.grow,
  right: { alignItems: 'flex-end' },
  loss: shared.loss,
  tag: { height: 20, paddingHorizontal: 8, borderRadius: 999, borderWidth: 1, borderColor: color.ink2, justifyContent: 'center', alignSelf: 'flex-start' },
  tagText: { fontFamily: font.monoMedium, fontSize: 10, lineHeight: 12, letterSpacing: 0.8, textTransform: 'uppercase', color: color.ink },
  warn: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, padding: 12, borderRadius: 8, backgroundColor: 'rgba(226,174,54,0.16)', borderWidth: 1, borderColor: color.mustard },
  warnText: { flex: 1, color: color.ink, fontSize: 14, lineHeight: 20 },
  lines: { gap: 8 },
  line: { flexDirection: 'row', gap: 12 },
  bullet: { width: 20, paddingTop: 4 },
  record: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  steps: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 8 },
  step: { height: 28, minWidth: 44, paddingHorizontal: 10, borderRadius: 999, alignItems: 'center', justifyContent: 'center', backgroundColor: color.sunk },
  stepOn: { backgroundColor: color.ink },
  stepText: { fontFamily: font.monoMedium, fontSize: 11, color: color.ink2 },
  stepTextOn: { color: color.onDisplay },
});
