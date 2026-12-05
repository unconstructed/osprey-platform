import { COIN_NAMES, type ActivityEntry, type ModelAccount, type Pool, type RiskLevelId, type Strategy, type TradeCoin } from '@osprey/shared';
import { Fragment, useId, useRef, type ComponentRef, type ReactNode } from 'react';
import { StyleSheet, Text, View, type AccessibilityActionEvent, type GestureResponderEvent, type StyleProp, type ViewStyle } from 'react-native';

import { Field } from '../../components/Field';
import { Card, Choice, Led, PRETEND_TRADE, Row, webOnly } from '../../components/ui';
import { formatOption, formatPct, formatPrice, formatQty, formatUsd, formatWhen } from '../../lib/format';
import { haptics } from '../../lib/haptics';
import { usePrices } from '../../state/prices';
import { color, font, radius, shadow, text } from '../../theme';
import { LEVEL_NAMES, LEVEL_ORDER, levelRank, modelRecord, numberProblem, parseNumber, type MixPreview, type NumberRange, type PermissionNeed } from './logic';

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

/**
 * The five levels as a slider, less risk on the left. The ink planet sits on the level picked; while that isn't yours
 * yet, yours keeps an open ring. With `onPick` it works: tap a mark or drag along it (and the arrow keys, or a screen
 * reader's adjust gesture). Picking only moves the planet: the screen's Confirm makes the change.
 */
export function LevelScale({ mine, picked, onPick }: { mine: RiskLevelId; picked?: RiskLevelId; onPick?: (id: RiskLevelId) => void }) {
  const at = picked ?? mine;
  const track = useRef<ComponentRef<typeof View>>(null);
  const box = useRef({ x: 0, width: 1 });
  // The level last sent by this drag, so one drag across a mark sends it once. Only touched in handlers.
  const sent = useRef<RiskLevelId | null>(null);
  const pick = (id: RiskLevelId | undefined, from: RiskLevelId) => {
    if (!onPick || !id || id === from) return;
    sent.current = id;
    haptics.select();
    onPick(id);
  };
  // The marks' centres sit 10 in from each end of the track.
  const pickAt = (pageX: number) => {
    const share = (pageX - box.current.x - 10) / Math.max(1, box.current.width - 20);
    pick(LEVEL_ORDER[Math.max(0, Math.min(LEVEL_ORDER.length - 1, Math.round(share * (LEVEL_ORDER.length - 1))))], sent.current ?? at);
  };
  // Keys and screen readers: one level at a time.
  const step = (by: number) => {
    const id = LEVEL_ORDER[levelRank(at) + by];
    if (!onPick || !id) return;
    haptics.select();
    onPick(id);
  };
  const onKeyDown = (e: { key: string }) => (e.key === 'ArrowRight' || e.key === 'ArrowUp' ? step(1) : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? step(-1) : undefined);
  const drag = onPick
    ? {
        onStartShouldSetResponder: () => true,
        onMoveShouldSetResponder: () => true,
        onResponderTerminationRequest: () => false,
        onResponderGrant: (e: GestureResponderEvent) => {
          const pageX = e.nativeEvent.pageX;
          sent.current = null;
          track.current?.measure((_x, _y, width, _h, left) => {
            box.current = { x: left, width };
            pickAt(pageX);
          });
        },
        onResponderMove: (e: GestureResponderEvent) => pickAt(e.nativeEvent.pageX),
        accessible: true,
        focusable: true,
        accessibilityRole: 'adjustable' as const,
        accessibilityActions: [{ name: 'increment' as const }, { name: 'decrement' as const }],
        onAccessibilityAction: (e: AccessibilityActionEvent) => step(e.nativeEvent.actionName === 'increment' ? 1 : -1),
        accessibilityValue: { min: 1, max: LEVEL_ORDER.length, now: levelRank(at) + 1, text: LEVEL_NAMES[at] },
      }
    : { accessibilityRole: 'image' as const };
  const marks = (render: (id: RiskLevelId, i: number) => ReactNode, between: (i: number) => ReactNode) =>
    LEVEL_ORDER.map((id, i) => (
      <Fragment key={id}>
        {i > 0 ? between(i) : null}
        <View style={styles.major}>{render(id, i)}</View>
      </Fragment>
    ));
  const label =
    at === mine
      ? `Your level: ${LEVEL_NAMES[mine]}, ${levelRank(mine) + 1} of 5, from less risk to more.`
      : `Picked: ${LEVEL_NAMES[at]}, ${levelRank(at) + 1} of 5. Your level is still ${LEVEL_NAMES[mine]} until you confirm.`;
  return (
    <View ref={track} accessibilityLabel={label} style={onPick ? styles.scaleTouch : null} {...drag} {...(onPick ? webOnly({ onKeyDown }) : null)}>
      <View pointerEvents="none">
        <View style={styles.scaleEnds}>
          <Text style={text.small}>Less risk</Text>
          <Text style={text.small}>More risk</Text>
        </View>
        <View style={styles.scale}>
          <View style={styles.scaleLine} />
          {marks(
            (id) =>
              id === at ? (
                <View style={styles.orbit}>
                  <View style={styles.planet} />
                </View>
              ) : id === mine ? (
                <View style={styles.ring} />
              ) : (
                <View style={styles.tick} />
              ),
            (i) => (
              <View key={`m${i}`} style={styles.minors}>
                {[0, 1, 2].map((k) => (
                  <View key={k} style={styles.minor} />
                ))}
              </View>
            ),
          )}
        </View>
        <View style={styles.scaleNums}>
          {marks(
            (id, i) => (
              <Text style={[styles.num, (id === mine || id === at) && styles.numOn]}>{String(i + 1).padStart(2, '0')}</Text>
            ),
            (i) => (
              <View key={`s${i}`} style={styles.grow} />
            ),
          )}
        </View>
      </View>
    </View>
  );
}

type AboveLevelProps = { level: RiskLevelId; mine: RiskLevelId; own?: boolean; compact?: boolean } | { text: string };

/** Said when a strategy's level is above yours. `compact`: one printed line, for a card. `text`: other words in the same box. */
export function AboveLevelNote(props: AboveLevelProps) {
  if ('text' in props) {
    return (
      <View style={styles.warn} accessibilityRole="alert">
        <Led on tint={color.mustard} still />
        <Text style={[text.body, styles.warnText]}>{props.text}</Text>
      </View>
    );
  }
  const { level, mine, own = false, compact = false } = props;
  if (compact) {
    return (
      <View
        style={styles.warnLine}
        accessibilityLabel={`Above your level: a ${LEVEL_NAMES[level]} strategy, and your level is ${LEVEL_NAMES[mine]}. You'll be asked to confirm.`}
      >
        <Led on tint={color.mustard} still />
        <Text style={[text.small, styles.warnLineText]}>{`Above your level · you'll confirm first`}</Text>
      </View>
    );
  }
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
    `type ${range.min} to ${range.max}${offLabel !== undefined ? ', or empty for off' : ''}`,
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

/** Every setting of a strategy as a NumberSetting: our picks, the one we recommend, and a field for your own value. */
export function SettingFields({ strategy, texts, onChange }: { strategy: Pick<Strategy, 'settings'>; texts: Record<string, string>; onChange: (key: string, text: string) => void }) {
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
          zeroLabel={s.min === 0 && s.key === 'stopLossPct' ? 'Off' : undefined}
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
  scaleTouch: { paddingVertical: 8, marginVertical: -8, cursor: 'pointer', userSelect: 'none' },
  mixBar: { height: 12, marginTop: 6, borderRadius: 6, flexDirection: 'row', overflow: 'hidden', backgroundColor: color.sunk, boxShadow: shadow.inset },
  mixPart: { flexBasis: 0, borderRightWidth: 1, borderRightColor: color.surface },
  mixLegend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 2, marginTop: 6 },
  mixKey: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  mixDot: { width: 8, height: 8, borderRadius: 4 },
  mixDotCash: { backgroundColor: color.sunk, borderWidth: 1, borderColor: color.ink2 },
  scaleEnds: { flexDirection: 'row', justifyContent: 'space-between' },
  scale: { height: 24, marginTop: 8, flexDirection: 'row', alignItems: 'center' },
  scaleLine: { position: 'absolute', left: 10, right: 10, top: 12, height: 1, backgroundColor: color.chartDim },
  major: { width: 20, alignItems: 'center', justifyContent: 'center' },
  minors: { flex: 1, flexDirection: 'row', justifyContent: 'space-evenly', alignItems: 'center' },
  minor: { width: 1, height: 6, backgroundColor: color.chartDim },
  tick: { width: 1, height: 12, backgroundColor: color.ink2 },
  orbit: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: color.ink2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.surface,
  },
  planet: { width: 10, height: 10, borderRadius: 5, backgroundColor: color.ink },
  ring: { width: 12, height: 12, borderRadius: 6, borderWidth: 1.5, borderColor: color.ink, backgroundColor: color.surface },
  scaleNums: { flexDirection: 'row', marginTop: 4 },
  num: { fontFamily: font.mono, fontSize: 11, lineHeight: 16, letterSpacing: 0.66, color: color.ink2, fontVariant: ['tabular-nums'] },
  numOn: { fontFamily: font.monoMedium, color: color.ink },
  warn: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    padding: 12,
    borderRadius: radius.sm,
    backgroundColor: color.mustardWash,
    borderWidth: 1,
    borderColor: color.mustard,
  },
  warnText: { flex: 1, color: color.ink, fontSize: 14, lineHeight: 20 },
  warnLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  warnLineText: { flex: 1, color: color.ink },
  strip: { flexDirection: 'row', borderRadius: radius.sm, backgroundColor: color.sunk, boxShadow: shadow.inset, paddingVertical: 12 },
  cell: { flex: 1, paddingHorizontal: 12 },
  cellRule: { borderLeftWidth: 1, borderLeftColor: color.line },
  lines: { gap: 8 },
  line: { flexDirection: 'row', gap: 12 },
  bullet: { width: 20, paddingTop: 4 },
});
