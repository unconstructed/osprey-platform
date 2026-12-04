import { useEffect, useState } from 'react';
import { Animated, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { NATIVE_DRIVER, useReducedMotion } from '../hooks/motion';
import { formatSignedPct } from '../lib/format';
import { STRATEGIES, type Strategy } from '../mock';
import { color, duration, ease, text } from '../theme';
import { strategyStatus, StrategySheet } from './StrategySheet';
import { Appear, Card, Led, Tap } from './ui';

export function strategiesMeta(paused: boolean): string {
  return paused ? 'All paused' : `${STRATEGIES.filter((s) => s.on).length} of ${STRATEGIES.length} running`;
}

/** The strategies, one row each. A row opens how it works. */
export function StrategiesCard({ paused, style }: { paused: boolean; style?: StyleProp<ViewStyle> }) {
  const [open, setOpen] = useState(false);
  // Kept after closing, so the sheet still has something to show while it slides away.
  const [shown, setShown] = useState<Strategy | null>(null);
  return (
    <>
      <Card style={[styles.list, style]}>
        {STRATEGIES.map((s, i) => {
          const status = strategyStatus(s, paused);
          return (
            <Appear key={s.name} index={i}>
              <Tap
                feedback="highlight"
                onPress={() => {
                  setShown(s);
                  setOpen(true);
                }}
                accessibilityRole="button"
                accessibilityLabel={`${s.name}. ${status}. 30 days ${formatSignedPct(s.return30dPct)}.`}
                accessibilityHint="Shows how it works"
                aria-expanded={open && shown?.name === s.name}
                style={[styles.row, i > 0 && styles.divider]}
              >
                <FadingLed on={s.on && !paused} />
                <View style={styles.main}>
                  <Text style={text.name} numberOfLines={1}>
                    {s.name}
                  </Text>
                  <Text style={text.small} numberOfLines={1}>
                    {status} · max drop {formatSignedPct(s.maxDropPct)}
                  </Text>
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

const styles = StyleSheet.create({
  list: { overflow: 'hidden' },
  row: { height: 64, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 16 },
  divider: { borderTopWidth: 1, borderTopColor: color.line },
  led: { width: 8, height: 8 },
  lit: { position: 'absolute', top: 0, left: 0 },
  main: { flex: 1, minWidth: 0, gap: 4 },
  value: { alignItems: 'flex-end', gap: 4 },
  loss: { color: color.loss },
});
