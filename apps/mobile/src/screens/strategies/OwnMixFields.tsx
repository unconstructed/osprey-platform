import type { Strategy, TradeCoin } from '@osprey/shared';
import { useId, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, Text, TextInput, View } from 'react-native';

import { SearchField } from '../../components/Field';
import { Icon } from '../../components/Icon';
import { Card, CoinMark, Tap } from '../../components/ui';
import { coinName } from '../../state/coins';
import { useTradeCoins } from '../../state/session';
import { color, font, radius, text } from '../../theme';
import { findCoins } from '../trade/coinList';
import { mixLine, ownMixKey, PICKED, stepShare, typedShare } from './logic';
import { partTint, ShareBar } from './ShareBar';
import { NumberTile, SheetTile, Tiles } from './tiles';

/**
 * Your own mix: one box for its coins, which opens the list of every coin with its share of the money, then the other
 * settings. No recommendation: it's your mix.
 */
export function OwnMixFields({
  strategy,
  texts,
  onChange,
  children,
}: {
  strategy: Pick<Strategy, 'settings' | 'coins'>;
  texts: Record<string, string>;
  onChange: (key: string, text: string) => void;
  children?: ReactNode;
}) {
  const tradable = useTradeCoins();
  const pct = (c: TradeCoin) => Number(texts[ownMixKey(c)]) || 0;
  // Real money offers its real coins only (the server refuses others). One already in the mix stays, to take it out.
  const coins = strategy.coins.filter((c) => tradable.includes(c) || pct(c) > 0);
  const mix = coins.filter((c) => pct(c) > 0).map((c) => ({ coin: c, pct: pct(c) }));
  const total = mix.reduce((sum, m) => sum + m.pct, 0);
  const shares = new Set(strategy.coins.map(ownMixKey));
  return (
    <Tiles>
      <SheetTile
        id={PICKED}
        label="Coins"
        title="Coins in your mix"
        value={mix.length ? mixLine(mix) : 'Pick'}
        bad={!mix.length || total > 100}
        full
        tall
        top={<MixTotal mix={mix} total={total} />}
        blocked={total > 100 ? `Take ${total - 100}% off first` : undefined}
      >
        <CoinShares coins={coins} mix={mix} onChange={(c, v) => onChange(ownMixKey(c), v)} />
      </SheetTile>
      {strategy.settings
        .filter((s) => !shares.has(s.key))
        .map((s) => (
          <NumberTile key={s.key} id={s.key} label={s.label} help={s.help} unit={s.unit} options={s.options} recommended={s.default} range={s} value={texts[s.key] ?? ''} onChange={(v) => onChange(s.key, v)} />
        ))}
      {children}
    </Tiles>
  );
}

type Mix = readonly { coin: TradeCoin; pct: number }[];

/** The mix as a bar, with what is in coins and what stays cash; past 100%, how much to take off. */
function MixTotal({ mix, total }: { mix: Mix; total: number }) {
  const over = total > 100;
  return (
    <View style={styles.total}>
      <ShareBar shares={over ? [1] : mix.map((m) => m.pct / 100)} tint={over ? () => color.loss : undefined} />
      <View style={styles.totalLine} accessibilityLiveRegion="polite" aria-live="polite">
        <Text style={[text.readout, over ? styles.loss : styles.ink]}>{over ? `${total}% in all` : `${total}% in coins`}</Text>
        <Text style={[text.readout, over && styles.loss]}>{over ? `Take ${total - 100}% off` : `${100 - total}% stays in cash`}</Text>
      </View>
    </View>
  );
}

/** Every coin with its share: the ones in the mix first, as they were when the list opened, so no row moves under a finger. */
function CoinShares({ coins, mix, onChange }: { coins: readonly TradeCoin[]; mix: Mix; onChange: (coin: TradeCoin, pct: string) => void }) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [first] = useState<ReadonlySet<TradeCoin>>(() => new Set(mix.map((m) => m.coin)));
  const found = findCoins(coins, query);
  const rows = (list: readonly TradeCoin[]) => (
    <Card style={styles.list}>
      {list.map((c, i) => {
        const at = mix.findIndex((m) => m.coin === c);
        return <ShareRow key={c} coin={c} first={i === 0} pct={at < 0 ? 0 : mix[at].pct} tint={at < 0 ? undefined : partTint(at)} onChange={(v) => onChange(c, v)} />;
      })}
    </Card>
  );
  const top = found.filter((c) => first.has(c));
  const more = found.filter((c) => !first.has(c));
  return (
    <View>
      <SearchField label="Find a coin" hideLabel nativeID={`mixcoin${id}`} value={query} onChangeText={setQuery} placeholder="Find a coin" />
      {top.length ? rows(top) : null}
      {more.length ? (
        <>
          {first.size ? <Text style={[text.label, styles.more]}>More coins</Text> : null}
          {rows(more)}
        </>
      ) : null}
      {found.length ? null : <Text style={[text.body, styles.more]}>{`No coin called “${query.trim()}” here.`}</Text>}
    </View>
  );
}

/** One coin: its name on the left; its share on the right, stepped by 5 or typed. */
function ShareRow({ coin, pct, tint, first, onChange }: { coin: TradeCoin; pct: number; tint?: string; first: boolean; onChange: (pct: string) => void }) {
  const name = coinName(coin);
  // What is typed stays as typed until you leave the box ("" and "2." too); the mix has it as a whole percent.
  const [draft, setDraft] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const step = (by: 1 | -1) => {
    setDraft(null);
    onChange(String(stepShare(pct, by)));
  };
  return (
    <View style={[styles.row, !first && styles.rule]}>
      <CoinMark coin={coin} size={36} ring={tint} />
      <Text style={[text.name, styles.name, !pct && styles.out]} numberOfLines={1}>
        {name}
      </Text>
      <Tap onPress={() => step(-1)} disabled={pct <= 0} haptic="select" feedback="highlight" insetRing accessibilityRole="button" accessibilityLabel={`Less ${name}`} style={[styles.step, pct <= 0 && styles.stepOff]}>
        <Icon name="dash" color={color.ink} size={20} />
      </Tap>
      <View style={[styles.box, pct > 0 && styles.boxIn, focused && styles.boxFocused]}>
        <TextInput
          value={draft ?? String(pct)}
          onChangeText={(t) => {
            const next = typedShare(t);
            if (next === null) return;
            setDraft(next === 100 ? '100' : t);
            onChange(String(next));
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            setDraft(null);
          }}
          selectTextOnFocus
          keyboardType="number-pad"
          inputMode="numeric"
          maxLength={3}
          accessibilityLabel={`${name}, percent of the money`}
          // The box's border is the focus ring, as in Field.
          {...(Platform.OS === 'web' ? { dataSet: { field: 'true' } } : null)}
          style={[styles.input, !pct && styles.out]}
        />
        <Text style={[styles.unit, !pct && styles.out]}>%</Text>
      </View>
      <Tap onPress={() => step(1)} disabled={pct >= 100} haptic="select" feedback="highlight" insetRing accessibilityRole="button" accessibilityLabel={`More ${name}`} style={[styles.step, pct >= 100 && styles.stepOff]}>
        <Icon name="plus" color={color.ink} size={20} />
      </Tap>
    </View>
  );
}

const styles = StyleSheet.create({
  total: { paddingBottom: 12 },
  totalLine: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, marginTop: 8 },
  ink: { color: color.ink },
  loss: { color: color.loss },
  list: { marginTop: 12, overflow: 'hidden' },
  more: { marginTop: 16 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 60, paddingLeft: 12, paddingRight: 4 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  name: { flex: 1, marginLeft: 12 },
  out: { color: color.ink2 },
  step: { width: 44, height: 48, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  stepOff: { opacity: 0.35 },
  box: { width: 68, height: 44, paddingRight: 10, borderRadius: radius.md, borderWidth: 1, borderColor: color.cardBorder, flexDirection: 'row', alignItems: 'center' },
  boxIn: { borderColor: color.borderStrong, backgroundColor: color.surface },
  // The thicker border takes 1 off the padding, so the number never shifts.
  boxFocused: { borderWidth: 2, borderColor: color.ink, paddingRight: 9 },
  input: {
    flex: 1,
    minWidth: 0,
    alignSelf: 'stretch',
    paddingVertical: 0,
    paddingHorizontal: 0,
    textAlign: 'right',
    fontFamily: font.monoMedium,
    // 16 or more stops iOS Safari zooming in on focus.
    fontSize: 16,
    color: color.ink,
    ...(Platform.OS === 'web' ? { outlineWidth: 0 } : null),
  },
  unit: { fontFamily: font.monoMedium, fontSize: 16, color: color.ink },
});
