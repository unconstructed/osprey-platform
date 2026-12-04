import { useEffect, useState } from 'react';
import { Animated, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useLayout } from '../hooks/layout';
import { NATIVE_DRIVER, useReducedMotion } from '../hooks/motion';
import { formatSignedPct } from '../lib/format';
import { STRATEGIES, type Strategy } from '../mock';
import { color, duration, ease, radius, text } from '../theme';
import { strategyStatus, StrategySheet } from './StrategySheet';
import { Appear, Card, Led, Tap } from './ui';

export function strategiesMeta(paused: boolean): string {
  return paused ? 'All paused' : `${STRATEGIES.filter((s) => s.on).length} of ${STRATEGIES.length} running`;
}

/**
 * The strategies, one row each. A row opens how it works. `compact` (a narrow column,
 * three across on desktop): the status and the max drop each get their own line, so
 * neither is ever cut.
 */
export function StrategiesCard({ paused, compact = false, style }: { paused: boolean; compact?: boolean; style?: StyleProp<ViewStyle> }) {
  const { cardPad } = useLayout();
  const [open, setOpen] = useState(false);
  // Kept after closing, so the sheet still has something to show while it slides away.
  const [shown, setShown] = useState<Strategy | null>(null);
  return (
    <>
      {/* Not clipped: the first and last rows round their own corners, so a keyboard
          focus ring drawn just outside a row stays whole. */}
      <Card style={style}>
        {STRATEGIES.map((s, i) => {
          const status = strategyStatus(s, paused, true);
          // Kept together, so a wrap never splits the number from its name.
          const drop = `max drop ${formatSignedPct(s.maxDropPct)}`.replace(/ /g, NBSP);
          const last = i === STRATEGIES.length - 1;
          return (
            <Appear key={s.name} index={i}>
              <Tap
                feedback="highlight"
                onPress={() => {
                  setShown(s);
                  setOpen(true);
                }}
                accessibilityRole="button"
                accessibilityLabel={`${s.name}. ${strategyStatus(s, paused)}. Max drop ${formatSignedPct(s.maxDropPct)}. 30 days ${formatSignedPct(s.return30dPct)}.`}
                accessibilityHint="Shows how it works"
                aria-expanded={open && shown?.name === s.name}
                style={[styles.row, { paddingHorizontal: cardPad }, i > 0 && styles.divider, i === 0 && styles.first, last && styles.last]}
              >
                <FadingLed on={s.on && !paused} />
                <View style={styles.main}>
                  <Text style={text.name} numberOfLines={1}>
                    {s.name}
                  </Text>
                  {compact ? (
                    <View>
                      <Text style={text.small} numberOfLines={1}>
                        {status}
                      </Text>
                      <Text style={text.small} numberOfLines={1}>
                        {drop}
                      </Text>
                    </View>
                  ) : (
                    // Two lines at most (a 320 phone): the row is tall enough for both.
                    <Text style={text.small} numberOfLines={2}>
                      {`${status} · ${drop}`}
                    </Text>
                  )}
                </View>
                <View style={styles.value}>
                  <Text style={[text.number, s.return30dPct < 0 && styles.loss]}>{formatSignedPct(s.return30dPct)}</Text>
                  <Text style={text.small}>30D</Text>
                </View>
              </Tap>
            </Appear>
          );
        })}
      </Card>
      <StrategySheet strategy={shown} visible={open} paused={paused} onClose={() => setOpen(false)} />
    </>
  );
}

/** A status light that fades out (150 ms) to its empty ring when the strategy stops, and back. */
function FadingLed({ on }: { on: boolean }) {
  const reduced = useReducedMotion();
  const [lit] = useState(() => new Animated.Value(on ? 1 : 0));
  useEffect(() => {
    const a = Animated.timing(lit, {
      toValue: on ? 1 : 0,
      duration: reduced ? duration.reduced : duration.toggle,
      easing: ease.outExpo,
      useNativeDriver: NATIVE_DRIVER,
    });
    a.start();
    return () => a.stop();
  }, [on, reduced, lit]);
  return (
    <View style={styles.led}>
      <Led on={false} size={8} />
      <Animated.View style={[styles.lit, { opacity: lit }]}>
        <Led on size={8} />
      </Animated.View>
    </View>
  );
}

const NBSP = '\u00a0';
// The card's corners, less its 1 pt border.
const INNER = radius.card - 1;

const styles = StyleSheet.create({
  row: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 16 },
  first: { borderTopLeftRadius: INNER, borderTopRightRadius: INNER },
  last: { borderBottomLeftRadius: INNER, borderBottomRightRadius: INNER },
  divider: { borderTopWidth: 1, borderTopColor: color.line },
  led: { width: 8, height: 8 },
  lit: { position: 'absolute', top: 0, left: 0 },
  main: { flex: 1, minWidth: 0, gap: 4 },
  value: { alignItems: 'flex-end', gap: 4 },
  loss: { color: color.loss },
});
