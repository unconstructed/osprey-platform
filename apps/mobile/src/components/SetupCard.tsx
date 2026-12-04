import { useEffect, useState } from 'react';
import { Animated, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { NATIVE_DRIVER, useReducedMotion } from '../hooks/motion';
import { haptics } from '../lib/haptics';
import { setupSteps, type SetupProgress, type SetupStep } from '../lib/setup';
import { useDemo } from '../state/demo';
import { useSession } from '../state/session';
import { color, duration, ease, font, size, text } from '../theme';
import { useWallet } from '../wallet/WalletProvider';
import { ProgressRing, SuccessMark } from './Celebrate';
import { Card, FoldAway, Skeleton, TextButton } from './ui';
import { useLogin } from './WalletPrompt';

// "Getting started": a few steps that teach the app, starting at 1 of 4 because the
// Demo account is already there. It celebrates finishing a step and finishing the
// list, and then goes away for good. No streaks, no counts of trades, no badges.
// Its actions are never orange: each screen's primary button stays the one to press.

type Variant = 'compact' | 'full';
type Style = StyleProp<ViewStyle>;

/**
 * `style` sits on the card (put its margin here), so nothing is left behind once it's gone.
 * `offerLogin` false leaves out the login step's own Log in, where the screen already has one (Account).
 */
export function SetupCard({ variant, offerLogin = true, style }: { variant: Variant; offerLogin?: boolean; style?: Style }) {
  const { setup, dismissSetup } = useSession();
  const { account } = useDemo();
  const wallet = useWallet();
  const progress = setupSteps({ demoReady: account !== null, earned: setup.earned, wallet: wallet.status });

  if (setup.dismissed) return null;
  if (!setup.loaded || account === null) return <SetupSkeleton style={style} />;
  return <SetupBody variant={variant} progress={progress} offerLogin={offerLogin} onDismiss={dismissSetup} style={style} />;
}

function SetupBody({
  variant,
  progress,
  offerLogin,
  onDismiss,
  style,
}: {
  variant: Variant;
  progress: SetupProgress;
  offerLogin: boolean;
  onDismiss: () => void;
  style?: Style;
}) {
  const { setup, setSetupSeen } = useSession();
  const { done, total, complete } = progress;
  // On the first show this session, whatever is already done counts as seen: no party
  // for old news. After that, steps done since the card last showed are celebrated.
  const [start] = useState(() => setup.seen ?? done);
  const [celebrated, setCelebrated] = useState(false);
  if (done > (setup.seen ?? start) && !celebrated) setCelebrated(true);

  useEffect(() => {
    const seen = setup.seen;
    if (seen === null || done < seen) {
      setSetupSeen(done);
      return;
    }
    if (done > seen) {
      // Finishing the list gets its own mark (with its own haptic).
      if (!complete) haptics.success();
      setSetupSeen(done);
    }
  }, [done, complete, setup.seen, setSetupSeen]);

  if (complete) return <AllSet play={celebrated} onDone={onDismiss} style={style} />;

  return (
    <Card padded style={style}>
      <Header done={done} total={total} />
      {variant === 'compact' ? (
        <>
          <Segments done={done} total={total} start={start} />
          {progress.next ? <NextRow step={progress.next} offerLogin={offerLogin} /> : null}
        </>
      ) : (
        <View style={styles.steps}>
          {progress.steps.map((s, i) => (
            <StepRow key={s.id} step={s} n={i + 1} isNext={progress.next?.id === s.id} offerLogin={offerLogin} />
          ))}
        </View>
      )}
    </Card>
  );
}

function Header({ done, total }: { done: number; total: number }) {
  return (
    <View style={styles.header}>
      <View style={styles.headerText}>
        <Text style={text.name} accessibilityRole="header">
          Getting started
        </Text>
        <Text style={text.label}>
          {done} of {total}
        </Text>
      </View>
      <ProgressRing value={total ? done / total : 0} size={32} accessibilityLabel={`Getting started, ${done} of ${total} done`} />
    </View>
  );
}

/** One segment per step, filled in ink from the left; new ones fill in over 300 ms. */
function Segments({ done, total, start }: { done: number; total: number; start: number }) {
  const reduced = useReducedMotion();
  const [fills] = useState(() => Array.from({ length: 4 }, (_, i) => new Animated.Value(i < start ? 1 : 0)));
  useEffect(() => {
    const anims = fills.map((v, i) =>
      Animated.timing(v, {
        toValue: i < done ? 1 : 0,
        duration: reduced ? 0 : duration.check,
        easing: ease.outExpo,
        useNativeDriver: NATIVE_DRIVER,
      }),
    );
    const all = Animated.stagger(reduced ? 0 : 80, anims);
    all.start();
    return () => all.stop();
  }, [done, reduced, fills]);

  return (
    <View style={styles.segments} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      {fills.slice(0, total).map((v, i) => (
        <View key={i} style={styles.segment}>
          <Animated.View style={[styles.segmentFill, { transform: [{ scaleX: v }] }]} />
        </View>
      ))}
    </View>
  );
}

/** The step's action: a text button, never the screen's orange one. */
function StepAction({ step, offerLogin }: { step: SetupStep; offerLogin: boolean }) {
  const { navigate } = useSession();
  const wallet = useWallet();
  const { login, opening } = useLogin(wallet);
  if (step.id === 'review') return <TextButton label="Review signal" onPress={() => navigate('home', 'signal')} />;
  if (step.id === 'trade') return <TextButton label="Open Trade" onPress={() => navigate('trade')} />;
  if (step.id === 'login' && offerLogin && wallet.status === 'out') return <TextButton label="Log in" onPress={login} loading={opening} />;
  return null;
}

function NextRow({ step, offerLogin }: { step: SetupStep; offerLogin: boolean }) {
  return (
    <View style={styles.next}>
      <Text style={[text.body, styles.nextText]} numberOfLines={2}>
        <Text style={styles.strong}>Next: </Text>
        {step.title}
      </Text>
      <StepAction step={step} offerLogin={offerLogin} />
    </View>
  );
}

function StepRow({ step, n, isNext, offerLogin }: { step: SetupStep; n: number; isNext: boolean; offerLogin: boolean }) {
  return (
    // A step that comes later: a dashed ring (planned, not drawn yet) and a quieter title,
    // never a faded row, so its words stay readable.
    <View style={styles.step}>
      {step.done ? (
        <SuccessMark size={24} play={false} haptic={false} />
      ) : (
        <View style={[styles.number, !step.available && styles.numberLater]}>
          <Text style={styles.numberText}>{n}</Text>
        </View>
      )}
      <View style={styles.stepText}>
        <Text style={[text.name, (step.done || !step.available) && styles.quietTitle]}>{step.title}</Text>
        <Text style={[text.fine, styles.detail]} numberOfLines={2}>
          {step.detail}
        </Text>
        {isNext ? <StepAction step={step} offerLogin={offerLogin} /> : null}
      </View>
    </View>
  );
}

/** "You're set up", for 3.5 seconds, then it folds away and doesn't come back. */
function AllSet({ play, onDone, style }: { play: boolean; onDone: () => void; style?: Style }) {
  return (
    <FoldAway after={duration.toast} onDone={onDone}>
      <Card padded style={style}>
        <View style={styles.allSet} aria-live="polite" accessibilityLiveRegion="polite">
          <SuccessMark size={40} play={play} haptic={play} />
          <View style={styles.headerText}>
            <Text style={text.heading}>{"You're set up"}</Text>
            <Text style={text.fine}>You know your way around Osprey.</Text>
          </View>
        </View>
      </Card>
    </FoldAway>
  );
}

function SetupSkeleton({ style }: { style?: Style }) {
  return (
    <Card padded style={style}>
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Skeleton width={128} height={16} />
          <Skeleton width={48} height={12} style={styles.gap4} />
        </View>
        <Skeleton width={32} height={32} radius={16} />
      </View>
      <Skeleton width="100%" height={6} radius={3} style={styles.gap16} />
    </Card>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  headerText: { flex: 1, gap: 4 },
  gap4: { marginTop: 4 },
  gap16: { marginTop: 16 },
  segments: { flexDirection: 'row', gap: 4, marginTop: 16 },
  segment: { flex: 1, height: 6, borderRadius: 3, backgroundColor: color.sunk, overflow: 'hidden' },
  segmentFill: { flex: 1, backgroundColor: color.ink, transformOrigin: 'left' },
  // The sentence keeps a readable width; its action sits at the card's right edge.
  next: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: 16, marginTop: 12 },
  nextText: { flex: 1, minWidth: 160, maxWidth: size.prose, color: color.ink },
  strong: { fontFamily: font.medium },
  steps: { marginTop: 16, gap: 16 },
  step: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  number: { width: 24, height: 24, borderRadius: 12, borderWidth: 1.5, borderColor: color.ink2, alignItems: 'center', justifyContent: 'center' },
  numberLater: { borderStyle: 'dashed' },
  numberText: { fontFamily: font.monoMedium, fontSize: 11, lineHeight: 12, color: color.ink2 },
  stepText: { flex: 1, gap: 2, maxWidth: size.prose },
  quietTitle: { color: color.ink2 },
  detail: { marginTop: 2 },
  allSet: { flexDirection: 'row', alignItems: 'center', gap: 16 },
});
