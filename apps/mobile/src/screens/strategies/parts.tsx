import { COIN_NAMES, type ActivityEntry, type ModelAccount, type Pool, type RiskLevelId, type Strategy, type TradeCoin } from '@osprey/shared';
import { useId, useState } from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { Field } from '../../components/Field';
import { Card, Choice, Choices, PRETEND_TRADE, Row } from '../../components/ui';
import { formatOption, formatPct, formatPrice, formatQty, formatUsd, formatWhen } from '../../lib/format';
import { usePrices } from '../../state/prices';
import { color, font, radius, shadow, text } from '../../theme';
import { LEVEL_NAMES, LEVEL_ORDER, levelRank, modelRecord, numberProblem, ownMixKey, parseNumber, PRICE_PICKS, pricePick, type MixPreview, type NumberRange, type PermissionNeed } from './logic';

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

/** Five bars rising left to right, lit in ink up to this level: where it sits among the five. */
function LevelBars({ level }: { level: RiskLevelId }) {
  const rank = levelRank(level);
  return (
    <View style={styles.bars} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      {LEVEL_ORDER.map((id, i) => (
        <View key={id} style={[styles.bar, { height: 4 + i * 2 }, i <= rank && styles.barOn]} />
      ))}
    </View>
  );
}

/** A printed level tag: the five-bar gauge and "BOLD". */
export function LevelTag({ level }: { level: RiskLevelId }) {
  return (
    <View style={styles.tag} accessibilityLabel={`${LEVEL_NAMES[level]} level, ${levelRank(level) + 1} of 5`}>
      <LevelBars level={level} />
      <Text style={styles.tagText}>{LEVEL_NAMES[level]}</Text>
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

/** The model account's live record, big: its value, the change since it started, its worst fall. */
export function ModelRecordView({ ma }: { ma: ModelAccount | null }) {
  if (!ma) {
    return (
      <View>
        <Text style={text.body}>{"The model account hasn't reported yet, so there's no live record to show."}</Text>
      </View>
    );
  }
  const r = modelRecord(ma);
  return (
    <View>
      <Text style={text.small}>Model account</Text>
      <Text style={[text.cash, styles.gap4]}>{r.value}</Text>
      <Text style={[text.readout, styles.gap4]}>
        <Text style={r.down ? styles.loss : styles.ink}>{`${r.change} · ${r.changePct}`}</Text>
        {` from ${formatUsd(ma.startUsd)} since ${r.since}`}
      </Text>
      <RecordStrip ma={ma} style={styles.gap16} />
      <Text style={[text.fine, styles.gap8]}>{`Pretend money traded live on the default settings. Updated ${formatWhen(ma.updatedAt)}.`}</Text>
    </View>
  );
}

/**
 * One window of a readout strip: a mono label over a number. Always ink: the loss colour is 4.3:1 on the sunk strip,
 * under 4.5, so a fall reads from its sign (−) instead.
 */
function Cell({ label, value, first = false }: { label: string; value: string; first?: boolean }) {
  return (
    <View style={[styles.cell, !first && styles.cellRule]}>
      <Text style={text.small} numberOfLines={1}>
        {label}
      </Text>
      <Text style={[text.number, styles.gap4]} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

/** The model account as a printed readout on a sunk strip: its change and worst fall since it started. */
export function RecordStrip({ ma, style }: { ma: ModelAccount | null; style?: StyleProp<ViewStyle> }) {
  const r = ma ? modelRecord(ma) : null;
  return (
    <View style={[styles.strip, style]}>
      {r ? (
        <>
          <Cell first label="Model account" value={r.changePct} />
          <Cell label="Worst fall" value={r.maxFall} />
        </>
      ) : (
        <Cell first label="Model account" value="No record yet" />
      )}
    </View>
  );
}

/**
 * A number the customer sets: quick picks (ours, with the one we recommend named) and a field to type any other value
 * in its range. The screen keeps the typed text and reads it with parseNumber. `offLabel`: an empty field is allowed
 * and means off.
 */
export function NumberSetting({
  label,
  help,
  unit = '',
  options,
  recommended,
  range,
  value,
  onChange,
  offLabel,
  zeroLabel,
}: {
  label: string;
  help?: string;
  unit?: string;
  options: readonly number[];
  recommended?: number;
  range: NumberRange;
  /** The field's text. */
  value: string;
  onChange: (text: string) => void;
  /** "Off": adds that pick, and lets the field stay empty. */
  offLabel?: string;
  /** What 0 is called, when 0 turns the setting off. */
  zeroLabel?: string;
}) {
  const id = useId();
  const n = parseNumber(value, range);
  const off = offLabel !== undefined && value.trim() === '';
  const picks: (number | null)[] = offLabel !== undefined ? [null, ...options] : [...options];
  const name = (o: number | null) => (o === null ? (offLabel ?? 'Off') : o === 0 && zeroLabel ? zeroLabel : formatOption(o, unit));
  // One short line: "Recommended 3% · type 1 to 50".
  const hint = [
    recommended !== undefined ? `Recommended ${name(recommended)}` : null,
    `type ${range.min} to ${range.max}${range.off ? ', or 0 for off' : ''}${offLabel !== undefined ? ', or empty for off' : ''}`,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <View>
      <Choice<number | null> label={label} options={picks} value={off ? null : (n ?? undefined)} onChange={(o) => onChange(o === null ? '' : String(o))} format={name} />
      <Field
        label={`${label}, your own value${unit ? ` in ${unit === '%' ? 'percent' : unit}` : ''}`}
        hideLabel
        size="text"
        nativeID={`setting${id}`}
        value={value}
        onChangeText={onChange}
        error={off ? null : numberProblem(value, range, unit)}
        hint={hint}
        keyboardType={range.decimals ? 'decimal-pad' : 'number-pad'}
        inputMode={range.decimals ? 'decimal' : 'numeric'}
        placeholder={offLabel ?? 'Your own value'}
        maxLength={6}
        style={styles.gap8}
      />
      {help ? <Text style={[text.fine, styles.gap4]}>{help}</Text> : null}
    </View>
  );
}

/**
 * A price to buy one coin at: picks a set % below its live price, or your own price typed. Says how far below the live
 * price it is, and that one at or above it buys at the next check.
 */
export function PriceSetting({
  label,
  coin,
  range,
  value,
  onChange,
}: {
  label: string;
  coin: TradeCoin | undefined;
  range: NumberRange;
  /** The field's text. */
  value: string;
  onChange: (text: string) => void;
}) {
  const id = useId();
  const { quotes } = usePrices();
  const now = coin ? quotes[coin]?.price : undefined;
  const n = parseNumber(value, range);
  const picked = now && n !== null ? PRICE_PICKS.find((pct) => pricePick(now, pct) === n) : undefined;
  const where =
    !now || n === null
      ? ''
      : n < now
        ? ` That’s ${formatPct(((now - n) / now) * 100, 1)} below.`
        : ' That’s at or above it, so it buys at the next check (about a minute).';
  return (
    <View>
      {now ? (
        <Choice<number> label={label} options={PRICE_PICKS} value={picked} onChange={(pct) => onChange(String(pricePick(now, pct)))} format={(pct) => `${pct}% below`} />
      ) : (
        <Text style={text.label}>{label}</Text>
      )}
      <Field
        label={`${label}, your own price in dollars`}
        hideLabel
        size="text"
        nativeID={`price${id}`}
        prefix="$"
        value={value}
        onChangeText={onChange}
        error={value.trim() === '' ? null : numberProblem(value, range, 'price')}
        hint={now ? `${coin} is ${formatPrice(now)} now.${where}` : coin ? `No live price for ${coin} right now.` : 'Pick a coin first.'}
        keyboardType="decimal-pad"
        inputMode="decimal"
        placeholder="Your own price"
        maxLength={16}
        style={styles.gap8}
      />
    </View>
  );
}

type SettingsProps = { strategy: Pick<Strategy, 'settings' | 'own' | 'coins'>; texts: Record<string, string>; onChange: (key: string, text: string) => void };

/**
 * Every setting of a strategy as a NumberSetting: our picks, the one we recommend, and a field for your own value.
 * Your own mix picks its coins first.
 */
export function SettingFields({ strategy, texts, onChange }: SettingsProps) {
  if (strategy.own) return <OwnMixFields strategy={strategy} texts={texts} onChange={onChange} />;
  return (
    <View style={shared.stack}>
      {strategy.settings.map((s) => (
        <NumberSetting
          key={s.key}
          label={s.label}
          help={s.help}
          unit={s.unit}
          options={s.options}
          recommended={s.default}
          range={s}
          value={texts[s.key] ?? ''}
          onChange={(v) => onChange(s.key, v)}
          zeroLabel={s.off ? 'Off' : undefined}
        />
      ))}
    </View>
  );
}

/**
 * Your own mix: the coins in it, a share for each (no recommendation: it's your mix), then the other settings. A coin
 * taken out is set to 0; one put in starts at 10%. A coin whose share is typed down to 0 keeps its field while this
 * form is open, so a 0 on the way to another number doesn't take it out.
 */
function OwnMixFields({ strategy, texts, onChange }: SettingsProps) {
  const shares = new Map(strategy.coins.map((c) => [ownMixKey(c), c]));
  const share = (c: TradeCoin) => strategy.settings.find((s) => s.key === ownMixKey(c));
  const [kept, setKept] = useState<ReadonlySet<TradeCoin>>(() => new Set());
  const picked = strategy.coins.filter((c) => {
    const s = share(c);
    return s && (kept.has(c) || parseNumber(texts[s.key] ?? '', s) !== 0);
  });
  return (
    <View style={shared.stack}>
      <View>
        <Choices
          label="Coins"
          options={strategy.coins}
          values={picked}
          onChange={(next) => {
            const c = strategy.coins.find((x) => next.includes(x) !== picked.includes(x));
            if (!c) return;
            const on = next.includes(c);
            setKept((old) => new Set([...old].filter((x) => x !== c)));
            onChange(ownMixKey(c), on ? '10' : '0');
          }}
        />
        <Text style={[text.fine, styles.gap4]}>Pick the coins, then a share of the money for each. The rest is cash.</Text>
      </View>
      {picked.map((c) => {
        const s = share(c);
        return s ? (
          <NumberSetting
            key={s.key}
            label={s.label}
            unit={s.unit}
            options={s.options}
            range={s}
            value={texts[s.key] ?? ''}
            onChange={(v) => {
              setKept((old) => (old.has(c) ? old : new Set([...old, c])));
              onChange(s.key, v);
            }}
          />
        ) : null;
      })}
      {strategy.settings
        .filter((s) => !shares.has(s.key))
        .map((s) => (
          <NumberSetting
            key={s.key}
            label={s.label}
            help={s.help}
            unit={s.unit}
            options={s.options}
            recommended={s.default}
            range={s}
            value={texts[s.key] ?? ''}
            onChange={(v) => onChange(s.key, v)}
          />
        ))}
    </View>
  );
}

const PART_TINTS = [color.accent, color.sage, color.mustard, color.ink2, color.graphite, color.chartDim];

/**
 * A strategy's money as one bar: a tinted part per coin, the sunk rest is cash, with the shares printed under it. It
 * redraws as the settings change.
 */
export function MixBar({ preview, style }: { preview: MixPreview; style?: StyleProp<ViewStyle> }) {
  const held = preview.parts.reduce((sum, p) => sum + p.share, 0);
  const cash = Math.max(0, 1 - held);
  const pct = (share: number) => formatPct(share * 100, share * 100 >= 10 || Number.isInteger(Math.round(share * 1000) / 10) ? 0 : 1);
  const words = [...preview.parts.map((p) => `${pct(p.share)} ${p.label}`), cash > 0.0005 ? `${pct(cash)} cash` : null].filter(Boolean).join(', ');
  return (
    <View style={style} accessibilityRole="image" accessibilityLabel={`${preview.caption}: ${words}.`}>
      {preview.caption ? <Text style={text.small}>{preview.caption}</Text> : null}
      <View style={styles.mixBar}>
        {preview.parts.map((p, i) => (
          <View key={p.key} style={[styles.mixPart, { flexGrow: p.share, backgroundColor: PART_TINTS[i % PART_TINTS.length] }]} />
        ))}
        {cash > 0.0005 ? <View style={{ flexGrow: cash }} /> : null}
      </View>
      <View style={styles.mixLegend}>
        {preview.parts.map((p, i) => (
          <View key={p.key} style={styles.mixKey}>
            <View style={[styles.mixDot, { backgroundColor: PART_TINTS[i % PART_TINTS.length] }]} />
            <Text style={text.readout}>{`${p.label} ${pct(p.share)}`}</Text>
          </View>
        ))}
        {cash > 0.0005 ? (
          <View style={styles.mixKey}>
            <View style={[styles.mixDot, styles.mixDotCash]} />
            <Text style={text.readout}>{`Cash ${pct(cash)}`}</Text>
          </View>
        ) : null}
      </View>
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
  gap12: { marginTop: 12 },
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
  gap16: shared.gap16,
  grow: shared.grow,
  loss: shared.loss,
  ink: shared.ink,
  tag: {
    height: 24,
    paddingHorizontal: 8,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: color.borderStrong,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
  },
  tagText: { fontFamily: font.monoMedium, fontSize: 11, lineHeight: 12, letterSpacing: 0.88, textTransform: 'uppercase', color: color.ink },
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: 2, height: 12 },
  bar: { width: 2, backgroundColor: color.chartDim, opacity: 0.5 },
  barOn: { backgroundColor: color.ink, opacity: 1 },
  // A 44 pt target around the ruler, without moving it.
  mixBar: { height: 12, marginTop: 6, borderRadius: 6, flexDirection: 'row', overflow: 'hidden', backgroundColor: color.sunk, boxShadow: shadow.inset },
  mixPart: { flexBasis: 0, borderRightWidth: 1, borderRightColor: color.surface },
  mixLegend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 2, marginTop: 6 },
  mixKey: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  mixDot: { width: 8, height: 8, borderRadius: 4 },
  mixDotCash: { backgroundColor: color.sunk, borderWidth: 1, borderColor: color.ink2 },
  strip: { flexDirection: 'row', borderRadius: radius.sm, backgroundColor: color.sunk, boxShadow: shadow.inset, paddingVertical: 12 },
  cell: { flex: 1, paddingHorizontal: 12 },
  cellRule: { borderLeftWidth: 1, borderLeftColor: color.line },
  lines: { gap: 8 },
  line: { flexDirection: 'row', gap: 12 },
  bullet: { width: 20, paddingTop: 4 },
});
