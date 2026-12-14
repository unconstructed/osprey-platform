import type { StockLevels, StockProfile } from '@osprey/shared';
import { useEffect, useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useRun, useStockLevels, useStockMixes, useStockProfile } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Appear, Button, Card, Loaded, Meta, Section, TextButton } from '../../components/ui';
import { NATIVE_DRIVER, useReducedMotion } from '../../hooks/motion';
import { announce } from '../../lib/announce';
import { haptics } from '../../lib/haptics';
import { useNav } from '../../nav/nav';
import { color, duration, ease, shadow, text } from '../../theme';
import { accessNow, levelName, tierOf } from '../trade/access';
import { LevelReading, OptionRow, ReadoutStrip, shared } from './parts';
import { FormSkeleton } from './skeletons';
import { mixForLevel } from './stockMixes';

// The stocks risk quiz (docs/stocks-plan.md section 4): an intro, six questions one at a time, then the level Osprey
// suggests. One route whose content changes by step, like SubscribeScreen. The API scores the answers and sets your
// stock level to its suggestion (a retake too); you can pick another right after. Stocks only: crypto stays as it is.

type Step = 'intro' | 'questions';

/** The risk quiz for stocks: the intro, the questions, then "We suggest Steady". */
export function QuizScreen() {
  const guide = useStockLevels();
  const profile = useStockProfile();
  const [result, setResult] = useState<StockProfile | null>(null);
  // Each state draws its own frame, so the result opens at the top.
  if (guide.data && result) return <QuizResult guide={guide.data} profile={result} />;
  if (guide.data) return <Quiz guide={guide.data} current={profile.data} onDone={setResult} />;
  return (
    <ScreenFrame title="Risk quiz">
      <Loaded q={guide} label="Loading the quiz" skeleton={<FormSkeleton label="Loading the quiz" sections={1} />}>
        {() => null}
      </Loaded>
    </ScreenFrame>
  );
}

function Quiz({ guide, current, onDone }: { guide: StockLevels; current: StockProfile | undefined; onDone: (p: StockProfile) => void }) {
  const { run, busy } = useRun();
  const [step, setStep] = useState<Step>('intro');
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const questions = guide.quiz;
  const question = questions[index];
  const last = index === questions.length - 1;
  const level = current?.level ?? null;

  const go = (i: number) => {
    setIndex(i);
    announce(`Question ${i + 1} of ${questions.length}. ${questions[i].text}`);
  };
  const next = async () => {
    if (!last) return go(index + 1);
    const p = await run(() => api.takeStockQuiz(answers), { invalidates: ['stockProfile', 'activity'] });
    if (p) onDone(p);
  };

  if (step === 'intro') {
    return (
      <ScreenFrame
        key="intro"
        title="Risk quiz"
        pinned={<Button label={level ? 'Retake the quiz' : 'Start the quiz'} variant="primary" onPress={() => setStep('questions')} />}
      >
        <Section n="01" title="The quiz" hint={<Hint id="stockQuiz" />}>
          <Card padded>
            <Text style={text.heading} accessibilityRole="header">
              Stocks, with training wheels
            </Text>
            <Text style={[text.body, shared.gap8]}>
              Six quick questions so we can suggest a safe place to start. Osprey only suggests: you can pick any level, and change it later in Account.
            </Text>
            {level ? (
              <Text style={[text.body, shared.gap8, shared.ink]}>
                {`Your stock level now: ${levelName(guide, level)}. Retaking sets it to what the quiz suggests; you can pick another right after.`}
              </Text>
            ) : null}
            <ReadoutStrip
              cells={[
                { label: 'Questions', value: String(questions.length) },
                { label: 'Takes', value: '2 min' },
                { label: 'Level for', value: 'Stocks' },
              ]}
              style={shared.gap16}
            />
          </Card>
        </Section>
      </ScreenFrame>
    );
  }

  const picked = answers[question.id];
  return (
    <ScreenFrame
      key="questions"
      title="Risk quiz"
      pinned={
        <Button
          label={last ? 'See my level' : 'Next'}
          variant="primary"
          onPress={() => void next()}
          loading={busy}
          disabledReason={picked ? null : 'Pick an answer.'}
        />
      }
    >
      <Section
        n={String(index + 1).padStart(2, '0')}
        title="Question"
        hint={<Hint id="stockQuiz" />}
        meta={<Meta>{`${index + 1} of ${questions.length}`}</Meta>}
      >
        <QuizProgress at={index + 1} of={questions.length} />
        {/* A new question fades up into place; its answers follow a beat later. */}
        <View key={question.id}>
          <Appear>
            <Text style={[text.heading, shared.gap16]} accessibilityRole="header">
              {question.text}
            </Text>
          </Appear>
          <Appear index={2}>
            <Card style={[styles.clip, shared.gap16]}>
              <View accessibilityRole="radiogroup" accessibilityLabel={question.text}>
                {question.answers.map((a, i) => (
                  <OptionRow
                    key={a.id}
                    first={i === 0}
                    label={a.text}
                    checked={picked === a.id}
                    onPress={() => setAnswers((old) => ({ ...old, [question.id]: a.id }))}
                  />
                ))}
              </View>
            </Card>
          </Appear>
        </View>
        {index > 0 ? <TextButton label="Previous question" icon="back" onPress={() => go(index - 1)} style={shared.gap8} /> : null}
      </Section>
    </ScreenFrame>
  );
}

/**
 * How far through the quiz: one printed tick per question on a sunk track, filled in ink up to this one (orange is kept
 * for act and live). The newest tick fills left to right; going back empties it the same way.
 */
function QuizProgress({ at, of }: { at: number; of: number }) {
  return (
    <View
      style={styles.ticks}
      accessibilityRole="progressbar"
      accessibilityLabel="Quiz progress"
      accessibilityValue={{ min: 0, max: of, now: at }}
      aria-valuemin={0}
      aria-valuemax={of}
      aria-valuenow={at}
    >
      {Array.from({ length: of }, (_, i) => (
        <Tick key={i} on={i < at} />
      ))}
    </View>
  );
}

function Tick({ on }: { on: boolean }) {
  const reduced = useReducedMotion();
  // Starts empty, so the first question's tick fills in as the quiz begins.
  const [fill] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (reduced) {
      fill.setValue(on ? 1 : 0);
      return;
    }
    const a = Animated.timing(fill, {
      toValue: on ? 1 : 0,
      duration: on ? duration.in : duration.out,
      easing: on ? ease.outExpo : ease.inSnappy,
      useNativeDriver: NATIVE_DRIVER,
    });
    a.start();
    return () => a.stop();
  }, [on, reduced, fill]);
  return (
    <View style={styles.tick}>
      <Animated.View style={[styles.tickFill, { transform: [{ scaleX: fill }] }]} />
    </View>
  );
}

/** After the quiz: the level Osprey suggests (now your stock level), why, and what it lets you buy. */
function QuizResult({ guide, profile }: { guide: StockLevels; profile: StockProfile }) {
  const nav = useNav();
  const level = profile.level ?? profile.suggested ?? 'steady';
  const name = levelName(guide, level);
  const tier = tierOf(guide, accessNow(profile));
  // The Osprey stock mix of this level: the way on from here.
  const mixes = useStockMixes();
  const mix = mixForLevel(mixes.data, level);
  useEffect(() => {
    announce(`We suggest ${name}`);
  }, [name]);
  // A light tap you can feel: the quiz is done.
  useEffect(() => {
    haptics.success();
  }, []);
  return (
    <ScreenFrame
      title="Risk quiz"
      pinned={
        mix ? (
          <Button label={`See the ${mix.name}`} variant="primary" onPress={() => nav.reset({ name: 'stockMix', slug: mix.slug })} />
        ) : (
          <Button label="Done" variant="primary" onPress={nav.back} />
        )
      }
    >
      <Section n="01" title="Your level" hint={<Hint id="stockLevel" />}>
        <Card padded>
          <LevelReading level={level} name={name} label="We suggest" hero />
          <View style={styles.rule} />
          {profile.why ? <Text style={[text.body, shared.gap16]}>{profile.why}</Text> : null}
          <Text style={[text.body, shared.gap8, shared.ink]}>{`Your stock level is now ${name}. It sets what you can buy in stocks; crypto stays as it is.`}</Text>
        </Card>
      </Section>
      <Section n="02" title="What you can buy" hint={<Hint id="accessTiers" />}>
        <Appear index={4}>
          <Card padded>
            <Text style={text.name}>{tier.name}</Text>
            <Text style={[text.body, shared.gap4]}>{tier.summary}</Text>
          </Card>
        </Appear>
        {/* Back to the tab's start, then the level screen: never a second copy of it under this one. */}
        <Button label="Pick another level" variant="secondary" onPress={() => nav.reset({ name: 'stockLevel' })} style={shared.gap16} />
        {mix ? <Button label="Done" variant="ghost" onPress={nav.back} style={shared.gap8} /> : null}
      </Section>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  // Printed ticks: a sunk track per question, filled in ink.
  ticks: { flexDirection: 'row', gap: 4 },
  tick: { flex: 1, height: 4, borderRadius: 2, backgroundColor: color.sunk, boxShadow: shadow.inset, overflow: 'hidden' },
  tickFill: { flex: 1, backgroundColor: color.ink, transformOrigin: 'left' },
  rule: { height: 1, backgroundColor: color.line, marginTop: 16 },
});
