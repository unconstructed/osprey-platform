import { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { NATIVE_DRIVER, useReducedMotion } from '../hooks/motion';
import { formatUsd } from '../lib/format';
import { haptics } from '../lib/haptics';
import { GUARDRAILS } from '../mock';
import { color, duration, ease, font, shadow, text } from '../theme';
import { Button, Card } from './ui';

// The safety limits and the pause. Running, Pause is an outlined button; once
// paused, Resume is the orange one where it can be the only one (Approve is off then),
// and ink where the screen already has its orange button (Live's login or test money).

/** Lit meter segments turn to the loss colour once this much of the limit is used. */
const WARN_AT = 0.8;

export function GuardrailsCard({
  paused,
  onTogglePause,
  primary = true,
  compact = false,
  style,
}: {
  paused: boolean;
  onTogglePause: () => void;
  /** Resume may be the screen's orange button. False: it is ink instead. */
  primary?: boolean;
  /** A narrow card (three across on desktop): a shorter name, so the limit fits on its line, and tighter gaps. */
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const reduced = useReducedMotion();
  const used = GUARDRAILS.lostTodayUsd / GUARDRAILS.dailyLossLimitUsd;
  const lit = Math.round(used * 10);
  // Near the limit the meter turns to the loss colour, and the words say so too (never colour alone).
  const warn = used > WARN_AT;
  const usedText = `${formatUsd(GUARDRAILS.lostTodayUsd, 0)} of ${formatUsd(GUARDRAILS.dailyLossLimitUsd, 0)} used today${warn ? ' · near limit' : ''}`;

  // A small pop each time it toggles (not on the first draw). Reduced motion: the colours just swap.
  const [scale] = useState(() => new Animated.Value(1));
  const last = useRef(paused);
  useEffect(() => {
    if (last.current === paused) return;
    last.current = paused;
    if (reduced) return;
    scale.setValue(0.97);
    const a = Animated.timing(scale, { toValue: 1, duration: duration.toggle, easing: ease.overshoot, useNativeDriver: NATIVE_DRIVER });
    a.start();
    return () => a.stop();
  }, [paused, reduced, scale]);

  const toggle = () => {
    // Pausing is a safety step done: it gets the firmer tick.
    if (paused) haptics.select();
    else haptics.success();
    onTogglePause();
  };

  return (
    <Card padded style={style}>
      {/* If it still doesn't fit, the amount moves under the name, on the right. */}
      <View style={[styles.row, styles.wrap]}>
        <Text style={styles.key}>{compact ? 'Loss limit' : 'Daily loss limit'}</Text>
        <Text style={[styles.val, styles.push]}>{usedText}</Text>
      </View>
      <View style={styles.meter} accessible accessibilityLabel={`Daily loss limit: ${usedText}`}>
        {Array.from({ length: 10 }, (_, i) => (
          <View key={i} style={[styles.segment, i < lit && (warn ? styles.segmentWarn : styles.segmentLit)]} />
        ))}
      </View>
      <View style={[styles.row, compact ? styles.gapTight : styles.gap]}>
        <Text style={styles.key}>Max per trade</Text>
        <Text style={styles.val}>{formatUsd(GUARDRAILS.maxPerTradeUsd, 0)}</Text>
      </View>
      <Animated.View style={[compact ? styles.gapTight : styles.gap, { transform: [{ scale }] }]}>
        <Button
          label={paused ? 'Resume trading' : 'Pause all trading'}
          icon={paused ? 'play' : 'pause'}
          variant="ghost"
          toggledOn={paused}
          onVariant={primary ? 'primary' : 'secondary'}
          onPress={toggle}
        />
      </Animated.View>
      <Text style={[text.fine, styles.fine]} aria-live="polite" accessibilityLiveRegion="polite">
        {paused ? 'All paused. Nothing was sold.' : 'Stops everything. Sells nothing.'}
      </Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 24, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  gap: { marginTop: 16 },
  gapTight: { marginTop: 12 },
  wrap: { flexWrap: 'wrap' },
  push: { marginLeft: 'auto', flexShrink: 0 },
  key: { fontFamily: font.regular, fontSize: 16, lineHeight: 24, color: color.ink },
  val: { flexShrink: 1, textAlign: 'right', fontFamily: font.mono, fontSize: 13, lineHeight: 20, color: color.ink2, fontVariant: ['tabular-nums'] },
  meter: { flexDirection: 'row', gap: 4, height: 8, marginTop: 8 },
  segment: { flex: 1, borderRadius: 2, backgroundColor: color.sunk, boxShadow: shadow.inset },
  segmentLit: { backgroundColor: color.ink },
  segmentWarn: { backgroundColor: color.loss },
  fine: { marginTop: 8, textAlign: 'center' },
});
