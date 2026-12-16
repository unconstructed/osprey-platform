import { COIN_NAMES } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Details, Led, Loaded, Row, Section } from '../../components/ui';
import { formatPct, formatUsd } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { color, text } from '../../theme';
import { DEFAULT_FEE_BUDGET, defaultSettings, FEE_BUDGET_HELP, isCustom, LEVEL_NAMES, levelFit, mixPreview, mixText, readSettings, settingTexts } from './logic';
import { LevelTag, Lines, MixBar, ModelRecordView, SettingFields, shared } from './parts';
import { StrategySkeleton } from './skeletons';
import { useSession } from '../../state/session';

/** One strategy: how it works, risks, coins, its model account, its settings (ours, or your own typed values) and Subscribe. */
export function StrategyScreen({ slug }: { slug: string }) {
  const nav = useNav();
  const real = useSession().mode === 'real';
  const q = useApi(`strategy:${slug}`, () => api.getStrategy(slug));
  const subs = useApi('subscriptions', api.getSubscriptions);
  const levels = useApi('riskLevels', api.getRiskLevels);
  const strategy = q.data;
  // What's typed in the settings; null until something is, so our recommendations show.
  const [typed, setTyped] = useState<Record<string, string> | null>(null);
  const [open, setOpen] = useState(false); // our settings are shown closed: most people keep them
  const texts = typed ?? (strategy ? settingTexts(defaultSettings(strategy)) : {});
  const read = strategy ? readSettings(strategy, texts) : { values: {}, problem: null };
  const mine = strategy ? (subs.data?.filter((x) => x.strategy === strategy.slug) ?? []) : [];
  // Your own mix: no coin, more than 100% in all, or a mix no level allows can't be set up.
  const fit = strategy?.own ? levelFit(strategy, read.values, levels.data) : null;

  // The screen's one action, in the thumb zone.
  const subscribe = strategy ? (
    <Button
      label={strategy.own ? (mine.length ? 'Set up another mix' : 'Set up your mix') : mine.length ? 'Subscribe again' : 'Subscribe'}
      variant="primary"
      onPress={() => nav.push({ name: 'subscribe', slug: strategy.slug, settings: read.values })}
      disabledReason={strategy.halted ? 'On hold right now, so it can’t be started.' : (read.problem ?? (fit?.level === null ? fit.problem : null))}
    />
  ) : undefined;

  return (
    <ScreenFrame title={q.data?.name ?? 'Strategy'} pinned={subscribe}>
      <Loaded q={q} label="Loading the strategy" skeleton={<StrategySkeleton />}>
        {(s) => {
          return (
            <>
              <Section n="01" title="Strategy">
                <Card padded>
                  <View style={shared.head}>
                    {s.own ? <Text style={text.label}>Level comes from your mix</Text> : <LevelTag level={s.level} />}
                    {s.halted ? (
                      <View style={shared.head}>
                        <Led on tint={color.loss} />
                        <Text style={text.label}>On hold</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={[text.title, shared.gap8]}>{s.name}</Text>
                  <Text style={[text.body, shared.gap8]}>{s.summary}</Text>
                  {s.halted ? <Text style={[text.body, shared.gap16, shared.ink]}>{"It's on hold for everyone while we check it, so it can't be started right now."}</Text> : null}
                </Card>
              </Section>

              <Section n="02" title="How it works">
                <Card padded>
                  <Details label={`See the ${s.howItWorks.length} steps`}>
                    <View style={shared.gap8}>
                      <Lines items={s.howItWorks} numbered />
                    </View>
                  </Details>
                </Card>
              </Section>

              <Section n="03" title="Risks">
                <Card padded>
                  {/* The main risk always shows; the rest fold away. */}
                  <Lines items={s.risks.slice(0, 1)} />
                  {s.risks.length > 1 ? (
                    <Details label={`${s.risks.length - 1} more ${s.risks.length === 2 ? 'risk' : 'risks'}`} style={shared.gap8}>
                      <Lines items={s.risks.slice(1)} />
                    </Details>
                  ) : null}
                </Card>
              </Section>

              <Section n="04" title="Coins">
                <Card>
                  {s.coins.map((c, i) => (
                    <Row key={c} first={i === 0} label={COIN_NAMES[c]} value={c} />
                  ))}
                  <Row label="Cash" detail="What isn't in coins stays as cash (USDC)" value="USDC" />
                </Card>
              </Section>

              <Section n="05" title={s.own ? 'Track record' : 'Model account'}>
                <Card padded>
                  {s.own ? (
                    <Text style={text.body}>None: it’s your mix, not one of our strategies, so there is no model account.</Text>
                  ) : (
                    <>
                      <ModelRecordView ma={s.modelAccount} />
                      {s.modelAccount ? <Text style={[text.body, shared.gap16]}>{`Holds now: ${mixText(s.modelAccount.targets)}.`}</Text> : null}
                    </>
                  )}
                </Card>
              </Section>

              <Section n="06" title="Settings" hint={<Hint id="strategySettings" />}>
                <Card padded>
                  <Text style={text.body}>{s.own || open ? 'Tap a pick or type your own. The bar shows what it would hold.' : 'Our recommended settings. Most people keep them.'}</Text>
                  <MixBar preview={mixPreview(s, read.values, levels.data?.find((l) => l.id === s.level))} style={shared.gap16} />
                  {s.own || open ? (
                    <View style={shared.gap24}>
                      <SettingFields strategy={s} texts={texts} onChange={(key, v) => setTyped({ ...texts, [key]: v })} />
                    </View>
                  ) : (
                    <Button label="Change settings" variant="ghost" onPress={() => setOpen(true)} style={shared.gap8} />
                  )}
                  {!s.own && open && isCustom(s, read.values) ? (
                    <Button label="Back to our recommendations" variant="ghost" onPress={() => setTyped(null)} style={shared.gap8} />
                  ) : null}
                  <View style={shared.gap24}>
                    <Text style={text.name}>Loss limit</Text>
                    <Text style={[text.fine, shared.gap4]}>
                      {s.own
                        ? 'Pauses it after a big fall. We recommend your mix’s level’s budget.'
                        : `Pauses it after a big fall. We recommend ${formatPct(s.lossLimitOptions[s.lossLimitOptions.length - 1] ?? 0)}.`}
                    </Text>
                    <Details label="More">
                      <Text style={text.fine}>
                        {`It pauses when it falls this far below its own peak. It stops trading but sells nothing: you still hold its coins, and they keep rising and falling with prices. You set it when you ${s.own ? 'start' : 'subscribe'}${s.own ? '.' : `; ${formatPct(s.lossLimitOptions[s.lossLimitOptions.length - 1] ?? 0)} is the ${LEVEL_NAMES[s.level]} level's budget for falls.`}`}
                      </Text>
                    </Details>
                  </View>
                  <View style={shared.gap24}>
                    <Text style={text.name}>Fee budget</Text>
                    <Text style={[text.fine, shared.gap4]}>{`A cap on fees. We recommend ${formatPct(DEFAULT_FEE_BUDGET)}.`}</Text>
                    <Details label="More">
                      <Text style={text.fine}>{`${FEE_BUDGET_HELP} You set it when you ${s.own ? 'start' : 'subscribe'}.`}</Text>
                    </Details>
                  </View>
                </Card>
              </Section>

              <Section n="07" title={mine.length ? 'Yours' : 'Start it'}>
                {mine.length ? (
                  <Card style={styles.clip}>
                    {mine.map((x, i) => (
                      <Row
                        key={x.id}
                        first={i === 0}
                        label={mine.length > 1 ? `Your subscription ${i + 1}` : 'Your subscription'}
                        detail={`${formatUsd(x.allocationUsd)} put in · ${x.status === 'paused' ? 'paused' : x.mode === 'auto' ? 'Auto-trade' : 'Approve each trade'}`}
                        value={x.sleeve.valueUsd !== null ? formatUsd(x.sleeve.valueUsd) : undefined}
                        onPress={() => nav.push({ name: 'subscription', id: x.id })}
                      />
                    ))}
                  </Card>
                ) : (
                  <Card padded>
                    <Text style={text.body}>
                      {real
                        ? s.own
                          ? 'Pick your mix, how much of your real money to put in, and how it trades.'
                          : 'Put in some of your real money and start. Our recommended settings are already filled in.'
                        : s.own
                          ? 'Pick your mix, how much pretend money to put in, and how it trades.'
                          : 'Put in some pretend money and start. Our recommended settings are already filled in.'}
                    </Text>
                  </Card>
                )}
              </Section>
            </>
          );
        }}
      </Loaded>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
});
