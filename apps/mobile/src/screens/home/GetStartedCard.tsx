import { useEffect, useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';

import { ProgressRing, SuccessMark } from '../../components/Celebrate';
import { Icon } from '../../components/Icon';
import { Button, Card, FoldAway, Row, Tap } from '../../components/ui';
import { useLayout } from '../../hooks/layout';
import { NATIVE_DRIVER, useReducedMotion } from '../../hooks/motion';
import { useNav } from '../../nav/nav';
import type { Route } from '../../nav/routes';
import { color, duration, ease, font, size, text } from '../../theme';
import type { StartStep } from './summary';

// "Get started" on Home while nothing runs on its own: a few steps, each opening its page until it is done, and one
// button for what comes next: turning crypto on and adding money (real money), then picking a strategy. Then the moment
// something is set up, a short "You're set up" that folds away. It rewards setting up, never trading: nothing here
// counts trades.

/** "1 of 3 done", for the section's label row. */
export function startMeta(steps: readonly StartStep[]): string {
  return `${steps.filter((s) => s.done).length} of ${steps.length} done`;
}

/** Where a step's work is done. */
const PAGES: Partial<Record<StartStep['key'], Route>> = { crypto: { name: 'realWallet' }, money: { name: 'realWallet' }, limit: { name: 'lossLimits' } };

export function GetStartedCard({ steps }: { steps: readonly StartStep[] }) {
  const { push } = useNav();
  const { cardPad } = useLayout();
  const done = steps.filter((s) => s.done).length;
  // Money first: a strategy has nothing to run on without it. The loss limit is a suggestion, never in the way.
  const next = steps.find((s) => !s.done && (s.key === 'crypto' || s.key === 'money'));
  return (
    <Card style={styles.clip}>
      <View style={{ padding: cardPad }}>
        <View style={styles.header}>
          <Text style={[text.heading, styles.grow]} accessibilityRole="header">
            Put your money to work
          </Text>
          <ProgressRing value={done / steps.length} size={44} accessibilityLabel={`Getting started, ${done} of ${steps.length} done`}>
            <Text style={styles.ringText}>{`${done}/${steps.length}`}</Text>
          </ProgressRing>
        </View>
        <Segments done={done} total={steps.length} />
        <View style={styles.steps}>
          {steps.map((s, i) => {
            const page = s.done ? undefined : PAGES[s.key];
            return <StepRow key={s.key} step={s} n={i + 1} onPress={page ? () => push(page) : undefined} />;
          })}
        </View>
        <Button label={next ? next.title : 'Pick a strategy'} variant="primary" onPress={() => push((next && PAGES[next.key]) ?? { name: 'strategies' })} style={styles.gap16} />
      </View>
      <View style={styles.links}>
        <Row first label="Set up your own mix" detail="Any coins and cash, in shares you pick" onPress={() => push({ name: 'strategy', slug: 'own-mix' })} />
        <Row label="Add a rule" detail="Buy the dip or a price drop, with a stop-loss" onPress={() => push({ name: 'rules' })} />
      </View>
    </Card>
  );
}

/** One segment per step, filled in ink from the left. The done ones fill in once, as the card first shows. */
function Segments({ done, total }: { done: number; total: number }) {
  const reduced = useReducedMotion();
  const [fills] = useState(() => Array.from({ length: total }, () => new Animated.Value(reduced ? 1 : 0)));
  useEffect(() => {
    const anims = fills.map((v, i) =>
      Animated.timing(v, { toValue: i < done ? 1 : 0, duration: reduced ? 0 : duration.check, easing: ease.outExpo, useNativeDriver: NATIVE_DRIVER }),
    );
    const all = Animated.stagger(reduced ? 0 : 80, anims);
    all.start();
    return () => all.stop();
  }, [done, reduced, fills]);
  return (
    <View style={styles.segments} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      {fills.map((v, i) => (
        <View key={i} style={styles.segment}>
          <Animated.View style={[styles.segmentFill, { transform: [{ scaleX: v }] }]} />
        </View>
      ))}
    </View>
  );
}

/** A done step has the ink check; the others their number in a ring. A step with onPress opens its screen. */
function StepRow({ step, n, onPress }: { step: StartStep; n: number; onPress?: () => void }) {
  const label = `Step ${n}, ${step.done ? 'done' : 'to do'}: ${step.title}. ${step.detail}`;
  const body = (
    <>
      {step.done ? (
        <SuccessMark size={24} play={false} haptic={false} />
      ) : (
        <View style={styles.number}>
          <Text style={styles.numberText}>{n}</Text>
        </View>
      )}
      <View style={styles.stepText}>
        <Text style={[text.name, step.done && styles.quiet]}>{step.title}</Text>
        <Text style={text.fine} numberOfLines={2}>
          {step.detail}
        </Text>
      </View>
      {onPress ? <Icon name="chevron" color={color.ink2} size={20} /> : null}
    </>
  );
  return onPress ? (
    <Tap feedback="highlight" onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={[styles.step, styles.stepTap]}>
      {body}
    </Tap>
  ) : (
    <View style={styles.step} accessible accessibilityLabel={label}>
      {body}
    </View>
  );
}

/**
 * "You're set up": shown once, the moment something is set up while Home is open. The check draws (with a light
 * tap) the first time it is actually on screen, not while another screen covers Home; 3.5 s later it folds away.
 */
export function SetUpDone({ onDone }: { onDone: () => void }) {
  const { sectionGap } = useLayout();
  const [seen, setSeen] = useState(false);
  const body = (play: boolean) => (
    <View style={{ paddingTop: sectionGap }}>
      <Card padded>
        <View style={styles.allSet} aria-live="polite" accessibilityLiveRegion="polite">
          <SuccessMark size={40} play={play} haptic={play} />
          <View style={styles.stepText}>
            <Text style={text.heading}>{"You're set up"}</Text>
            <Text style={text.fine} numberOfLines={2}>
              It&apos;s listed below. Change or pause it any time.
            </Text>
          </View>
        </View>
      </Card>
    </View>
  );
  return (
    // A covered screen measures 0 wide: it counts as seen once it has a size.
    <View onLayout={(e) => (e.nativeEvent.layout.width > 0 ? setSeen(true) : undefined)}>
      {seen ? (
        <FoldAway after={duration.toast} onDone={onDone}>
          {body(true)}
        </FoldAway>
      ) : (
        body(false)
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  grow: { flex: 1 },
  ringText: { fontFamily: font.monoMedium, fontSize: 11, lineHeight: 12, color: color.ink, fontVariant: ['tabular-nums'] },
  segments: { flexDirection: 'row', gap: 4, marginTop: 16 },
  segment: { flex: 1, height: 6, borderRadius: 3, backgroundColor: color.sunk, overflow: 'hidden' },
  segmentFill: { flex: 1, backgroundColor: color.ink, transformOrigin: 'left' },
  steps: { marginTop: 16, gap: 12 },
  step: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  // A tappable step: at least 48 tall, its highlight reaching a little past the text.
  stepTap: { minHeight: 48, marginHorizontal: -8, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, alignItems: 'center' },
  number: { width: 24, height: 24, borderRadius: 12, borderWidth: 1.5, borderColor: color.ink, alignItems: 'center', justifyContent: 'center' },
  numberText: { fontFamily: font.monoMedium, fontSize: 11, lineHeight: 12, color: color.ink },
  stepText: { flex: 1, gap: 2, maxWidth: size.prose },
  quiet: { color: color.ink2 },
  gap16: { marginTop: 16 },
  links: { borderTopWidth: 1, borderTopColor: color.line, backgroundColor: color.sunk },
  allSet: { flexDirection: 'row', alignItems: 'center', gap: 16 },
});
