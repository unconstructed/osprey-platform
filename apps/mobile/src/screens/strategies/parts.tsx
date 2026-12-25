import { type ActivityEntry, type ModelAccount, type Pool, type RiskLevelId, type Strategy, type TradeCoin } from '@osprey/shared';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Animated, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { coinName } from '../../state/coins';
import { Field } from '../../components/Field';
import { usePaper } from '../../api/hooks';
import { Card, Choice, Choices, Row, Tap } from '../../components/ui';
import { NATIVE_DRIVER, useReducedMotion } from '../../hooks/motion';
import { formatOption, formatPct, formatPrice, formatQty, formatUsd, formatWhen } from '../../lib/format';
import { usePrices } from '../../state/prices';
import { color, duration, ease, font, radius, shadow, text } from '../../theme';
import { useTradeCoins } from '../../state/session';
import { DEFAULT_FEE_BUDGET, FEE_BUDGET_HELP, FEE_BUDGET_PICKS, FEE_BUDGET_RANGE, LEVEL_NAMES, LEVEL_ORDER, levelRank, LOSS_LIMIT_HELP, LOSS_LIMIT_RANGE, modelRecord, numberProblem, ownMixKey, parseNumber, PICKED, PRICE_PICKS, pricePick, type MixPreview, type NumberRange, type PermissionNeed } from './logic';
import { NumberTile, SheetRow, SheetTile, Tiles } from './tiles';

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

/** How it trades, as a row in its own card that opens the choice. */
export function ModeRow({ value, onChange }: { value: Mode; onChange: (m: Mode) => void }) {
  return (
    <Card style={styles.clip}>
      <SheetRow first label="How it trades" value={MODE_NAMES[value]}>
        <ModeChoice value={value} onChange={onChange} />
      </SheetRow>
    </Card>
  );
}

/** A strategy's loss limit, as a box beside its settings. */
export function LossLimitTile({ value, onChange, options, suggested }: { value: string; onChange: (t: string) => void; options: readonly number[]; suggested?: number }) {
  return <NumberTile label="Loss limit" help={LOSS_LIMIT_HELP} unit="%" sign="−" options={options} recommended={suggested} range={LOSS_LIMIT_RANGE} value={value} onChange={onChange} />;
}

/** A strategy's fee budget, as a box beside its settings. */
export function FeeBudgetTile({ value, onChange }: { value: string; onChange: (t: string) => void }) {
  return <NumberTile label="Fee budget" help={FEE_BUDGET_HELP} unit="%" options={FEE_BUDGET_PICKS} recommended={DEFAULT_FEE_BUDGET} range={FEE_BUDGET_RANGE} value={value} onChange={onChange} />;
}

/** One line on what the auto-trading permission lacks. */
export function permissionText(need: PermissionNeed): string | null {
  if (!need) return null;
  if (need.kind === 'none') return 'Auto-trade needs the auto-trading permission, and it is not on.';
  return `Your auto-trading permission doesn't cover ${need.coins.join(', ')}.`;
}

/** Five bars rising left to right, lit in ink up to this level: where it sits among the five. */
export function LevelBars({ level }: { level: RiskLevelId }) {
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

const GAUGE = {
  md: { bar: 4, gap: 3, base: 6, step: 4 },
  lg: { bar: 6, gap: 4, base: 10, step: 6 },
} as const;
/** The gauge's bars rise one after another, this far apart. */
const RISE_STEP = duration.staggerStep * 2;

/**
 * The five-bar gauge, bigger than LevelBars: bars rising left to right, lit in ink up to this level. `play`: once, on
 * mount, the bars rise into place one after another, like a reading coming up (a quick fade under reduced motion).
 */
export function LevelGauge({ level, size = 'md', play = false }: { level: RiskLevelId; size?: keyof typeof GAUGE; play?: boolean }) {
  const reduced = useReducedMotion();
  const g = GAUGE[size];
  const rank = levelRank(level);
  // Decided once, on mount: a later re-render never replays it.
  const [plan] = useState(() => ({ rise: play && !reduced, fade: play && reduced }));
  const [values] = useState(() => LEVEL_ORDER.map(() => new Animated.Value(plan.rise || plan.fade ? 0 : 1)));
  useEffect(() => {
    if (!plan.rise && !plan.fade) return;
    const a = plan.fade
      ? Animated.parallel(values.map((v) => Animated.timing(v, { toValue: 1, duration: duration.reduced, useNativeDriver: NATIVE_DRIVER })))
      : Animated.stagger(
          RISE_STEP,
          values.map((v) => Animated.timing(v, { toValue: 1, duration: duration.in, easing: ease.outExpo, useNativeDriver: NATIVE_DRIVER })),
        );
    a.start();
    return () => a.stop();
  }, [plan, values]);
  return (
    <View
      style={[styles.gauge, { gap: g.gap, height: g.base + 4 * g.step }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
    >
      {LEVEL_ORDER.map((id, i) => (
        <Animated.View key={id} style={plan.fade ? { opacity: values[i] } : [styles.gaugeRise, { transform: [{ scaleY: values[i] }] }]}>
          <View style={[styles.bar, styles.gaugeBar, { width: g.bar, height: g.base + i * g.step }, i <= rank && styles.barOn]} />
        </Animated.View>
      ))}
    </View>
  );
}

/**
 * A level as a printed reading: its name, and the gauge with "Level 2 of 5". `label` goes above the name ("We
 * suggest"). `hero`: the quiz's result, with the name big and the bars rising into place.
 */
export function LevelReading({ level, name, label, hero = false }: { level: RiskLevelId; name: string; label?: string; hero?: boolean }) {
  const where = `Level ${levelRank(level) + 1} of 5`;
  return (
    <View style={[styles.reading, hero && styles.readingHero]}>
      <View style={styles.grow}>
        {label ? <Text style={text.label}>{label}</Text> : null}
        <Text style={[hero ? [text.hero, styles.heroName] : text.heading, label ? styles.gap4 : null]} accessibilityRole="header">
          {name}
        </Text>
      </View>
      <View style={[styles.readingGauge, hero && styles.readingGaugeHero]}>
        <LevelGauge level={level} size={hero ? 'lg' : 'md'} play={hero} />
        <Text style={text.small}>{where}</Text>
      </View>
    </View>
  );
}

/** A small printed tag: mono capitals in a hairline box ("Standard"), or filled in ink (`inverse`) for what's yours. */
export function PrintedTag({ label, inverse = false }: { label: string; inverse?: boolean }) {
  return (
    <View style={[styles.tag, inverse && styles.tagInverse]}>
      <Text style={[styles.tagText, inverse && styles.tagTextInverse]}>{label}</Text>
    </View>
  );
}

/** The radio mark: a ring, and an ink dot that pops in (a little overshoot) once it's picked. */
function RadioMark({ checked }: { checked: boolean }) {
  const reduced = useReducedMotion();
  const [pop] = useState(() => new Animated.Value(checked ? 1 : 0));
  useEffect(() => {
    if (reduced) {
      pop.setValue(checked ? 1 : 0);
      return;
    }
    const a = Animated.timing(pop, {
      toValue: checked ? 1 : 0,
      duration: checked ? duration.toggle : duration.press,
      easing: checked ? ease.overshoot : ease.inSnappy,
      useNativeDriver: NATIVE_DRIVER,
    });
    a.start();
    return () => a.stop();
  }, [checked, reduced, pop]);
  return (
    <View style={[styles.radio, checked && styles.radioOn]}>
      <Animated.View style={[styles.radioDot, { opacity: pop, transform: [{ scale: pop }] }]} />
    </View>
  );
}

/**
 * One of a few choices, as a full-width row with a radio mark: a quiz answer, a level. Stack them in a Card inside a
 * View with accessibilityRole "radiogroup". The picked one gets an ink rule down its left edge and a faint ink wash.
 * `tag`: a short printed tag on the right ("Standard"); `lead`: a small mark before the label (a level's bars).
 */
export function OptionRow({
  label,
  detail,
  tag,
  lead,
  checked,
  onPress,
  disabled = false,
  first = false,
}: {
  label: string;
  detail?: string;
  tag?: string;
  lead?: ReactNode;
  checked: boolean;
  onPress: () => void;
  disabled?: boolean;
  /** The first row in its card has no rule above it. */
  first?: boolean;
}) {
  return (
    <Tap
      onPress={onPress}
      disabled={disabled}
      feedback="highlight"
      haptic="select"
      insetRing
      accessibilityRole="radio"
      accessibilityState={{ checked, selected: checked }}
      aria-checked={checked}
      accessibilityLabel={[label, detail, tag].filter(Boolean).join('. ')}
      style={[styles.option, !!detail && styles.optionTall, !first && styles.optionRule, disabled && styles.optionOff]}
    >
      {checked ? <View pointerEvents="none" style={styles.optionOn} /> : null}
      <RadioMark checked={checked} />
      <View style={styles.grow}>
        <View style={styles.optionHead}>
          {lead}
          <Text style={[text.name, styles.grow]}>{label}</Text>
          {tag ? <PrintedTag label={tag} /> : null}
        </View>
        {detail ? <Text style={[text.fine, styles.gap4]}>{detail}</Text> : null}
      </View>
    </Tap>
  );
}

/** A printed readout on a sunk strip: a few short labels, each over its value ("Questions" over "6"). */
export function ReadoutStrip({ cells, style }: { cells: readonly { label: string; value: string }[]; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.strip, style]}>
      {cells.map((c, i) => (
        <Cell key={c.label} first={i === 0} label={c.label} value={c.value} />
      ))}
    </View>
  );
}

/**
 * Test it first's measures as a small table on a sunk strip: a row per measure, your mix (or the rule: `name`) against
 * the S&P 500, each row read out whole. Values never shrink to fit: a note (the month of a worst drop) goes on its own
 * line.
 */
export function MeasureTable({
  rows,
  name = 'Your mix',
  style,
}: {
  rows: readonly { label: string; mix: string; sp500: string; mixNote?: string; sp500Note?: string }[];
  name?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const value = (v: string, note: string | undefined, dim: boolean) => (
    <View style={styles.tableCell}>
      <Text style={[text.number, dim && styles.tableDim]}>{v}</Text>
      {note ? <Text style={text.fine}>{note}</Text> : null}
    </View>
  );
  return (
    <View style={[styles.table, style]}>
      <View style={styles.tableRow} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <View style={styles.tableLabel} />
        <Text style={[text.small, styles.tableCell, shared.ink]}>{name}</Text>
        <Text style={[text.small, styles.tableCell]}>{'S&P 500'}</Text>
      </View>
      {rows.map((r) => (
        <View
          key={r.label}
          style={[styles.tableRow, styles.tableRule]}
          accessible
          accessibilityLabel={`${r.label}: ${name.toLowerCase()} ${r.mix}${r.mixNote ? ` (${r.mixNote})` : ''}, S&P 500 ${r.sp500}${r.sp500Note ? ` (${r.sp500Note})` : ''}.`}
        >
          <Text style={[text.small, styles.tableLabel]}>{r.label}</Text>
          {value(r.mix, r.mixNote, false)}
          {value(r.sp500, r.sp500Note, true)}
        </View>
      ))}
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
      <Text style={[text.fine, styles.gap8]}>{`Simulated: the default settings traded at live prices, with no real money. Updated ${formatWhen(ma.updatedAt)}.`}</Text>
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

/** Hours on a pick, short enough for one row: "6 h", "24 h", "3 days". */
const hoursPick = (h: number): string => (h >= 48 && h % 24 === 0 ? `${h / 24} days` : `${h} h`);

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
  const name = (o: number | null) => (o === null ? (offLabel ?? 'Off') : o === 0 && zeroLabel ? zeroLabel : unit === 'hours' ? hoursPick(o) : formatOption(o, unit));
  const days = unit === 'hours' && n !== null && n >= 48 ? `${n} hours is ${formatOption(Math.round(n / 2.4) / 10, 'days')}` : null;
  // One short line: "Recommended 3% · 1 to 50".
  const hint = [
    recommended !== undefined ? `Recommended ${name(recommended)}` : null,
    `${range.min} to ${range.max}${unit === 'hours' ? ' hours' : ''}${range.off ? ', 0 is off' : ''}${offLabel !== undefined ? ', or blank' : ''}`,
    days,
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
 * A price to buy at: picks a set % below the live price (`now`, of `symbol`), or your own price typed. Says how far
 * below the live price it is, and when one at or above it buys (`whenAbove`: "the next check (about a minute)" for a
 * coin, "the next look (the next trading day)" for a stock). `pickFirst`: what to say before anything is picked.
 */
export function PriceSetting({
  label,
  symbol,
  now,
  whenAbove,
  pickFirst,
  range,
  value,
  onChange,
}: {
  label: string;
  symbol: string | undefined;
  /** Its live price, when known. */
  now: number | undefined;
  whenAbove: string;
  pickFirst: string;
  range: NumberRange;
  /** The field's text. */
  value: string;
  onChange: (text: string) => void;
}) {
  const id = useId();
  const n = parseNumber(value, range);
  const picked = now && n !== null ? PRICE_PICKS.find((pct) => pricePick(now, pct) === n) : undefined;
  const where =
    !now || n === null
      ? ''
      : n < now
        ? ` That’s ${formatPct(((now - n) / now) * 100, 1)} below.`
        : ` That’s at or above it, so it buys at ${whenAbove}.`;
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
        hint={now ? `${symbol} is ${formatPrice(now)} now.${where}` : symbol ? `No live price for ${symbol} right now.` : pickFirst}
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
 * Every setting of a strategy as a box that opens a sheet: our picks, the one we recommend, and your own value. Your
 * own mix picks its coins first. `children`: more boxes after its own (its loss limit and fee budget).
 */
export function SettingFields({ strategy, texts, onChange, children }: SettingsProps & { children?: ReactNode }) {
  if (strategy.own) {
    return (
      <OwnMixFields strategy={strategy} texts={texts} onChange={onChange}>
        {children}
      </OwnMixFields>
    );
  }
  return (
    <Tiles>
      {strategy.settings.map((s) => (
        <NumberTile
          key={s.key}
          id={s.key}
          label={s.label}
          help={s.help}
          unit={s.unit}
          sign={s.key === 'takeProfitPct' ? '+' : s.key === 'stopLossPct' ? '−' : undefined}
          options={s.options}
          recommended={s.default}
          range={s}
          value={texts[s.key] ?? ''}
          onChange={(v) => onChange(s.key, v)}
          zeroLabel={s.off ? 'Off' : undefined}
        />
      ))}
      {children}
    </Tiles>
  );
}

/**
 * Your own mix: the coins in it, a share for each (no recommendation: it's your mix), then the other settings. A coin
 * taken out is set to 0; one put in starts at 10%. A coin whose share is typed down to 0 keeps its box while this form
 * is open, so a 0 on the way to another number doesn't take it out.
 */
function OwnMixFields({ strategy, texts, onChange, children }: SettingsProps & { children?: ReactNode }) {
  // Real money offers its real coins only (the server refuses others).
  const tradable = useTradeCoins();
  const coins = strategy.coins.filter((c) => tradable.includes(c));
  const shares = new Map(strategy.coins.map((c) => [ownMixKey(c), c]));
  const share = (c: TradeCoin) => strategy.settings.find((s) => s.key === ownMixKey(c));
  const [kept, setKept] = useState<ReadonlySet<TradeCoin>>(() => new Set());
  const picked = coins.filter((c) => {
    const s = share(c);
    return s && (kept.has(c) || parseNumber(texts[s.key] ?? '', s) !== 0);
  });
  return (
    <Tiles>
      <SheetTile
        id={PICKED}
        label="Coins"
        help="Pick the coins, then a share of the money for each. The rest is cash."
        value={!picked.length ? 'Pick' : picked.length <= 4 ? picked.join(', ') : `${picked.length} coins`}
        bad={!picked.length}
        wide
        tall
      >
        <Choices
          label="Coins"
          options={coins}
          values={picked}
          onChange={(next) => {
            const c = coins.find((x) => next.includes(x) !== picked.includes(x));
            if (!c) return;
            const on = next.includes(c);
            setKept((old) => new Set([...old].filter((x) => x !== c)));
            onChange(ownMixKey(c), on ? '10' : '0');
          }}
        />
      </SheetTile>
      {strategy.settings
        .filter((s) => !shares.has(s.key))
        .map((s) => (
          <NumberTile key={s.key} id={s.key} label={s.label} help={s.help} unit={s.unit} options={s.options} recommended={s.default} range={s} value={texts[s.key] ?? ''} onChange={(v) => onChange(s.key, v)} />
        ))}
      {picked.map((c) => {
        const s = share(c);
        return s ? (
          <NumberTile
            key={s.key}
            id={s.key}
            label={s.label}
            help={`How much of the money is in ${coinName(c)}.`}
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
      {children}
    </Tiles>
  );
}

const PART_TINTS = [color.accent, color.sage, color.mustard, color.ink2, color.graphite, color.chartDim];

/**
 * A strategy's money as one bar: a tinted part per coin, the sunk rest is cash, with the shares printed under it. It
 * redraws as the settings change. `tints`: a tint per part instead of the coins' (a stock mix's stocks, bonds and
 * T-bills). `dark`: drawn on the dark "What it does" card.
 */
export function MixBar({ preview, tints, dark = false, style }: { preview: MixPreview; tints?: readonly string[]; dark?: boolean; style?: StyleProp<ViewStyle> }) {
  const tint = (i: number) => {
    const t = tints?.[i] ?? PART_TINTS[i % PART_TINTS.length];
    return dark && t === color.graphite ? color.onDisplay2 : t; // graphite is lost on the dark card
  };
  const held = preview.parts.reduce((sum, p) => sum + p.share, 0);
  const cash = Math.max(0, 1 - held);
  const pct = (share: number) => formatPct(share * 100, share * 100 >= 10 || Number.isInteger(Math.round(share * 1000) / 10) ? 0 : 1);
  const words = [...preview.parts.map((p) => `${pct(p.share)} ${p.label}`), cash > 0.0005 ? `${pct(cash)} cash` : null].filter(Boolean).join(', ');
  return (
    <View style={style} accessibilityRole="image" accessibilityLabel={`${preview.caption}: ${words}.`}>
      {preview.caption ? <Text style={[text.small, dark && styles.dim]}>{preview.caption}</Text> : null}
      <View style={[styles.mixBar, dark && styles.mixBarDark]}>
        {preview.parts.map((p, i) => (
          <View key={p.key} style={[styles.mixPart, dark && styles.mixPartDark, { flexGrow: p.share, backgroundColor: tint(i) }]} />
        ))}
        {cash > 0.0005 ? <View style={{ flexGrow: cash }} /> : null}
      </View>
      <View style={styles.mixLegend}>
        {preview.parts.map((p, i) => (
          <View key={p.key} style={styles.mixKey}>
            <View style={[styles.mixDot, { backgroundColor: tint(i) }]} />
            <Text style={[text.readout, dark && styles.onDark]}>{`${p.label} ${pct(p.share)}`}</Text>
          </View>
        ))}
        {cash > 0.0005 ? (
          <View style={styles.mixKey}>
            <View style={[styles.mixDot, dark ? styles.mixDotCashDark : styles.mixDotCash]} />
            <Text style={[text.readout, dark && styles.onDark]}>{`Cash ${pct(cash)}`}</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** A pool's cash and coins, valued at the latest prices. */
export function PoolRows({ pool }: { pool: Pool }) {
  const paper = usePaper();
  const { quotes } = usePrices();
  const coins = (Object.entries(pool.qty) as [TradeCoin, number][]).filter(([, q]) => q > 0);
  return (
    <Card>
      <Row first label="Cash" detail={paper ? 'USDC, paper money' : 'USDC, in your wallet on Base'} value={formatUsd(pool.cash)} />
      {coins.map(([coin, q]) => {
        const price = quotes[coin]?.price;
        return (
          <Row
            key={coin}
            label={`${coinName(coin)} (${coin})`}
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
  const paper = usePaper();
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
          detail={[e.why, e.fill ? `${formatWhen(e.at)} · ${paper ? 'Paper trade' : 'Swapped on Base'}` : formatWhen(e.at)].filter(Boolean).join('\n')}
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
  clip: { overflow: 'hidden' },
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
  tagInverse: { backgroundColor: color.ink, borderColor: color.ink },
  tagTextInverse: { color: color.onDisplay },
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: 2, height: 12 },
  bar: { width: 2, backgroundColor: color.chartDim, opacity: 0.5 },
  barOn: { backgroundColor: color.ink, opacity: 1 },
  gauge: { flexDirection: 'row', alignItems: 'flex-end' },
  // Each bar grows up from the baseline.
  gaugeRise: { transformOrigin: 'bottom' },
  gaugeBar: { borderRadius: 1 },
  reading: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  readingHero: { alignItems: 'flex-end' },
  readingGauge: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  readingGaugeHero: { flexDirection: 'column', alignItems: 'flex-end', gap: 8, paddingBottom: 8 },
  heroName: { color: color.ink },
  // A 44 pt target around the ruler, without moving it.
  mixBar: { height: 12, marginTop: 6, borderRadius: 6, flexDirection: 'row', overflow: 'hidden', backgroundColor: color.sunk, boxShadow: shadow.inset },
  mixPart: { flexBasis: 0, borderRightWidth: 1, borderRightColor: color.surface },
  mixBarDark: { backgroundColor: color.onDisplayWash, boxShadow: undefined },
  mixPartDark: { borderRightColor: color.display },
  mixDotCashDark: { borderWidth: 1, borderColor: color.onDisplay2 },
  onDark: { color: color.onDisplay },
  dim: { color: color.onDisplay2 },
  mixLegend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 2, marginTop: 6 },
  mixKey: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  mixDot: { width: 8, height: 8, borderRadius: 4 },
  mixDotCash: { backgroundColor: color.sunk, borderWidth: 1, borderColor: color.ink2 },
  strip: { flexDirection: 'row', borderRadius: radius.sm, backgroundColor: color.sunk, boxShadow: shadow.inset, paddingVertical: 12 },
  cell: { flex: 1, paddingHorizontal: 12 },
  cellRule: { borderLeftWidth: 1, borderLeftColor: color.line },
  table: { borderRadius: radius.sm, backgroundColor: color.sunk, boxShadow: shadow.inset, paddingHorizontal: 12, paddingVertical: 4 },
  tableRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingVertical: 8 },
  tableRule: { borderTopWidth: 1, borderTopColor: color.line },
  tableLabel: { width: 84, paddingTop: 2 },
  tableCell: { flex: 1 },
  tableDim: { color: color.ink2 },
  lines: { gap: 8 },
  line: { flexDirection: 'row', gap: 12 },
  // 52 pt or taller: a big, easy target for a quiz answer.
  option: { minHeight: 52, paddingHorizontal: 16, paddingVertical: 14, flexDirection: 'row', alignItems: 'center', gap: 12 },
  // With a detail under the label, the mark lines up with the label's line, not the middle of the row.
  optionTall: { alignItems: 'flex-start' },
  optionRule: { borderTopWidth: 1, borderTopColor: color.line },
  optionOff: { opacity: 0.45 },
  // The picked row: an ink rule down the left edge over a faint ink wash (a tint of ink, not a new colour).
  optionOn: { ...StyleSheet.absoluteFill, backgroundColor: color.inkWash, borderLeftWidth: 3, borderLeftColor: color.ink },
  optionHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  radio: { width: 20, height: 20, marginVertical: 2, borderRadius: 10, borderWidth: 1.5, borderColor: color.ink2, alignItems: 'center', justifyContent: 'center' },
  radioOn: { borderColor: color.ink, borderWidth: 2 },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: color.ink },
  bullet: { width: 20, paddingTop: 4 },
});
