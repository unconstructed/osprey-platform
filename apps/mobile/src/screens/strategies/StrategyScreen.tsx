import { COIN_NAMES } from '@osprey/shared';
import { Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Led, Loaded, PLACEHOLDER_NOTE, PlaceholderBadge, Row, Section } from '../../components/ui';
import { formatPct, formatUsd } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { isAboveLevel, LEVEL_NAMES, mixText } from './logic';
import { AboveLevelNote, LevelTag, Lines, ModelRecordView, shared, StepsView } from './parts';

/** One strategy: how it works, risks, coins, its model account, its settings in steps, and Subscribe. */
export function StrategyScreen({ slug }: { slug: string }) {
  const { me } = useSession();
  const nav = useNav();
  const q = useApi(`strategy:${slug}`, () => api.getStrategy(slug));
  const subs = useApi('subscriptions', api.getSubscriptions);

  return (
    <ScreenFrame title={q.data?.name ?? 'Strategy'}>
      <Loaded q={q} label="Loading the strategy">
        {(s) => {
          const mine = subs.data?.filter((x) => x.strategy === s.slug) ?? [];
          return (
            <>
              <Section n="01" title="Strategy" meta={s.own ? undefined : <PlaceholderBadge />}>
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
                  {s.own || s.summary.includes('Placeholder') ? null : <Text style={[text.fine, shared.gap8]}>{`${PLACEHOLDER_NOTE}.`}</Text>}
                  {!s.own && isAboveLevel(s.level, me.riskLevel) ? (
                    <View style={shared.gap16}>
                      <AboveLevelNote level={s.level} mine={me.riskLevel} />
                    </View>
                  ) : null}
                  {s.halted ? <Text style={[text.body, shared.gap16, shared.ink]}>{"It's on hold for everyone while we check it, so it can't be started right now."}</Text> : null}
                </Card>
              </Section>

              <Section n="02" title="How it works">
                <Card padded>
                  <Lines items={s.howItWorks} numbered />
                </Card>
              </Section>

              <Section n="03" title="Risks">
                <Card padded>
                  <Lines items={s.risks} />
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
                    <Text style={text.body}>None: it’s your mix, not one of our strategies, so there is no model account or backtest.</Text>
                  ) : (
                    <>
                      <ModelRecordView ma={s.modelAccount} />
                      {s.modelAccount ? <Text style={[text.body, shared.gap16]}>{`Holds now: ${mixText(s.modelAccount.targets)}.`}</Text> : null}
                    </>
                  )}
                </Card>
              </Section>

              <Section n="06" title="Settings" meta={s.own ? undefined : <PlaceholderBadge label="Placeholder ranges" />}>
                <Card padded>
                  <Text style={text.body}>Each setting moves in steps. The dark step is the default; you pick yours when you subscribe.</Text>
                  {s.settings.map((setting) => (
                    <View key={setting.key} style={shared.gap24}>
                      <Text style={text.name}>{setting.label}</Text>
                      <Text style={[text.fine, shared.gap4]}>{setting.help}</Text>
                      <StepsView setting={setting} />
                    </View>
                  ))}
                  <View style={shared.gap24}>
                    <Text style={text.name}>Loss limit</Text>
                    <Text style={[text.fine, shared.gap4]}>
                      {s.own
                        ? 'Pauses it when it falls this far below its own peak. Nothing is sold. Its choices go up to your mix’s level’s budget for falls; these are for the default mix.'
                        : `Pauses the strategy when it falls this far below its own peak. Nothing is sold. Default ${formatPct(s.lossLimitOptions[s.lossLimitOptions.length - 1] ?? 0)}, the ${LEVEL_NAMES[s.level]} level's budget for falls.`}
                    </Text>
                    <StepsView setting={{ key: 'lossLimitPct', label: 'Loss limit', help: '', unit: '%', options: s.lossLimitOptions, default: s.lossLimitOptions[s.lossLimitOptions.length - 1] ?? 0 }} />
                  </View>
                </Card>
              </Section>

              <Section n="07" title="Start it">
                <Card padded>
                  {mine.length ? (
                    <View style={shared.stack}>
                      <Text style={text.body}>{`You already run this strategy with ${formatUsd(mine.reduce((sum, x) => sum + x.allocationUsd, 0))}.`}</Text>
                      {mine.map((x) => (
                        <Button key={x.id} label="Open your subscription" variant="secondary" onPress={() => nav.push({ name: 'subscription', id: x.id })} />
                      ))}
                    </View>
                  ) : (
                    <Text style={text.body}>{s.own ? 'Pick your mix, how much pretend money to put in, and how it trades.' : 'Pick your settings, how much pretend money to put in, and how it trades.'}</Text>
                  )}
                  <Button
                    label={s.own ? (mine.length ? 'Set up another mix' : 'Set up your mix') : mine.length ? 'Subscribe again' : 'Subscribe'}
                    variant="primary"
                    onPress={() => nav.push({ name: 'subscribe', slug: s.slug })}
                    disabledReason={s.halted ? 'On hold right now, so it can’t be started.' : null}
                    style={shared.gap16}
                  />
                </Card>
              </Section>
            </>
          );
        }}
      </Loaded>
    </ScreenFrame>
  );
}
