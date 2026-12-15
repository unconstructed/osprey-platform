import type { RiskLevelId, StockLevels, StockProfile } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useRun, useStockLevels, useStockProfile, type ApiKey } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { ScreenFrame } from '../../components/ScreenFrame';
import { useToast } from '../../components/Toast';
import { Button, Card, ConfirmSheet, Led, Loaded, Meta, Section, TextButton, TextField } from '../../components/ui';
import { usePullToRefresh } from '../../hooks/refresh';
import { confirmWithBiometrics } from '../../lib/biometric';
import { useNav } from '../../nav/nav';
import { color, text } from '../../theme';
import { LevelBars, LevelReading, OptionRow, PrintedTag, shared } from '../strategies/parts';
import { FormSkeleton } from '../strategies/skeletons';
import {
  accessNow,
  afterGodMode,
  dayTime,
  godModeNow,
  godModeText,
  levelName,
  levelSource,
  quizDue,
  switchText,
  tierOf,
  typedIt,
  untilQuiz,
  whyLine,
} from '../trade/access';

// Account's stock risk level (docs/stocks-plan.md section 4): your level from the quiz, picking another, the three
// access tiers, and God mode (type "I understand", then it turns on 24 hours later). Stocks only: crypto has no
// customer level (decision 18). The API checks every stock order against it.

/** What a change here touches. */
const CHANGES: ApiKey[] = ['stockProfile', 'activity'];

export function StockLevelScreen() {
  const profile = useStockProfile();
  const guide = useStockLevels();
  const refresh = usePullToRefresh(
    () => {
      void profile.refresh();
      void guide.refresh();
    },
    profile.refreshing || guide.refreshing,
  );
  const skeleton = <FormSkeleton label="Loading your stock level" />;
  return (
    <ScreenFrame title="Stock risk level" refresh={refresh}>
      <Loaded q={profile} label="Loading your stock level" skeleton={skeleton}>
        {(p) => (
          <Loaded q={guide} label="Loading your stock level" skeleton={skeleton}>
            {(g) => <LevelSections profile={p} guide={g} />}
          </Loaded>
        )}
      </Loaded>
    </ScreenFrame>
  );
}

function LevelSections({ profile: p, guide }: { profile: StockProfile; guide: StockLevels }) {
  const nav = useNav();
  const toast = useToast();
  const { run, busy } = useRun();
  // The level in the confirm sheet stays while the sheet slides away.
  const [target, setTarget] = useState<RiskLevelId | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [typed, setTyped] = useState('');
  const [sending, setSending] = useState(false);
  const [turnOff, setTurnOff] = useState(false);
  const level = p.level;
  const access = accessNow(p);
  const god = godModeNow(p.godMode);
  const why = whyLine(p, guide);

  const pick = async () => {
    if (!target) return;
    await run(() => api.setStockLevel(target), { invalidates: CHANGES, success: `Your stock level is ${levelName(guide, target)}.` });
    setConfirming(false);
  };

  const unlock = async () => {
    if (!typedIt(typed) || sending) return;
    setSending(true);
    try {
      if (!(await confirmWithBiometrics('Unlock God mode'))) {
        toast.show('Not confirmed, so nothing changed.', 'error');
        return;
      }
      const r = await run(() => api.askForGodMode(typed), { invalidates: CHANGES });
      if (!r) return;
      toast.show(r.godMode.onAt ? `God mode turns on ${dayTime(r.godMode.onAt)}.` : 'God mode is on its way.', 'success');
      setUnlocking(false);
      setTyped('');
    } finally {
      setSending(false);
    }
  };

  const stop = async () => {
    await run(api.cancelGodMode, { invalidates: CHANGES, success: god === 'on' ? 'God mode is off.' : 'God mode is cancelled.' });
    setTurnOff(false);
  };

  return (
    <>
      <Section n="01" title="Your level" hint={<Hint id="stockLevel" />}>
        {level === null ? (
          <Card padded>
            <Text style={text.heading}>No level yet</Text>
            <Text style={[text.body, shared.gap8]}>{`Take the two-minute quiz and Osprey suggests a level for stocks. ${untilQuiz(p, guide)}`}</Text>
            <Button label="Take the quiz" variant="primary" onPress={() => nav.push({ name: 'stockQuiz' })} style={shared.gap16} />
          </Card>
        ) : (
          <Card padded>
            <LevelReading level={level} name={levelName(guide, level)} />
            <Text style={[text.fine, shared.gap4]}>{levelSource(p, guide, true)}</Text>
            {why ? <Text style={[text.body, shared.gap8]}>{why}</Text> : null}
            {quizDue(p) ? <Text style={[text.body, shared.gap8, shared.ink]}>It’s been a year: retake the quiz?</Text> : null}
            <Button label="Retake the quiz" variant="ghost" onPress={() => nav.push({ name: 'stockQuiz' })} style={shared.gap16} />
          </Card>
        )}
      </Section>

      <Section n="02" title="Pick a level">
        <Card style={styles.clip}>
          <View accessibilityRole="radiogroup" accessibilityLabel="Your stock level">
            {guide.levels.map((l, i) => (
              <OptionRow
                key={l.id}
                first={i === 0}
                label={l.name}
                lead={<LevelBars level={l.id} />}
                detail={l.forWho}
                tag={tierOf(guide, l.access).name}
                checked={l.id === level}
                disabled={level === null}
                onPress={() => {
                  if (l.id === level) return;
                  setTarget(l.id);
                  setConfirming(true);
                }}
              />
            ))}
          </View>
        </Card>
        {level === null ? <Text style={[text.fine, shared.gap8]}>Take the quiz first: Osprey suggests a level, then you can pick any of the five.</Text> : null}
      </Section>

      <Section n="03" title="Access" hint={<Hint id="accessTiers" />}>
        <View style={styles.tiers}>
          {guide.tiers.map((t) => {
            const yours = t.id === access;
            return (
              <Card key={t.id} padded style={yours ? styles.yours : null}>
                <View style={shared.between}>
                  <Text style={text.name}>{t.name}</Text>
                  {yours ? <PrintedTag label="Yours" inverse /> : null}
                </View>
                <Text style={[text.body, shared.gap4]}>{t.summary}</Text>
              </Card>
            );
          })}
        </View>
      </Section>

      <Section
        n="04"
        title="God mode"
        hint={<Hint id="godMode" />}
        meta={god === 'off' ? undefined : <Meta led={<Led on tint={god === 'on' ? color.accent : color.mustard} />}>{god === 'on' ? 'On' : 'Waiting'}</Meta>}
      >
        <Card padded>
          <Text style={text.body}>{godModeText(p.godMode)}</Text>
          {god === 'off' && !unlocking ? <Button label="Unlock God mode" variant="secondary" onPress={() => setUnlocking(true)} style={shared.gap16} /> : null}
          {god === 'waiting' ? <Button label="Cancel God mode" variant="secondary" onPress={() => void stop()} loading={busy} style={shared.gap16} /> : null}
          {god === 'on' ? <Button label="Turn off God mode" variant="secondary" onPress={() => setTurnOff(true)} style={shared.gap16} /> : null}
        </Card>
        {god === 'off' && unlocking ? (
          <Card padded style={[shared.gap8, styles.warn]}>
            <Text style={text.heading} accessibilityRole="header">
              God mode removes Osprey’s caps
            </Text>
            <Text style={[text.body, shared.gap8]}>
              You can lose money much faster: leveraged funds can fall 50% in days. Always on: Osprey’s kill switch, your own limits and your broker’s limits. Never:
              margin, options or shorting. You can cancel until it turns on.
            </Text>
            <View style={shared.gap16}>
              <TextField label="Type “I understand”" value={typed} onChange={setTyped} maxLength={40} autoComplete="off" />
            </View>
            <Button
              label="Unlock in 24 hours"
              variant="danger"
              onPress={() => void unlock()}
              loading={sending}
              disabledReason={typedIt(typed) ? null : 'Type “I understand” first.'}
              style={shared.gap16}
            />
            <TextButton
              label="Not now"
              onPress={() => {
                setUnlocking(false);
                setTyped('');
              }}
              style={shared.gap8}
            />
          </Card>
        ) : null}
      </Section>

      <ConfirmSheet
        visible={confirming}
        title={target ? `Switch to ${levelName(guide, target)}?` : 'Switch level?'}
        body={target ? switchText(p, target, guide) : undefined}
        confirmLabel={target ? `Switch to ${levelName(guide, target)}` : 'Switch'}
        cancelLabel={level ? `Keep ${levelName(guide, level)}` : 'Keep it'}
        busy={busy}
        onConfirm={() => void pick()}
        onCancel={() => setConfirming(false)}
      />
      <ConfirmSheet
        visible={turnOff}
        title="Turn off God mode?"
        body={`You go back to ${afterGodMode(p, guide).name} right away. Turning it on again takes another 24 hours.`}
        confirmLabel="Turn off God mode"
        cancelLabel="Keep God mode"
        busy={busy}
        onConfirm={() => void stop()}
        onCancel={() => setTurnOff(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  tiers: { gap: 8 },
  // Yours: a 2 pt ink border, as in the mockup.
  yours: { borderWidth: 2, borderColor: color.ink },
  // The unlock panel: a hairline in the loss colour, since it is about losing money faster.
  warn: { borderColor: color.loss },
});
