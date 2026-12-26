import { StyleSheet } from 'react-native';

import { Notice } from '../../components/StateView';
import type { SignInOutcome } from '../../lib/signInSheet';

/** What happened to a broker's sign-in window, when it didn't simply open: a link to continue, or an error to retry. */
export function SignInNotice({
  outcome,
  onContinue,
  onRetry,
  busy,
  who = 'Alpaca',
}: {
  outcome: SignInOutcome | null;
  onContinue: (url: string) => void;
  onRetry: () => void;
  busy: boolean;
  who?: string;
}) {
  if (outcome?.kind === 'link') {
    return (
      <Notice
        tone="info"
        body={`Your browser didn't open ${who}'s window. Continue to ${who} to sign in there.`}
        action={{ label: `Continue to ${who}`, onPress: () => onContinue(outcome.url) }}
        style={styles.gap16}
      />
    );
  }
  if (outcome?.kind === 'failed') {
    return <Notice tone="error" body={outcome.message} action={{ label: 'Try again', onPress: onRetry, loading: busy }} style={styles.gap16} />;
  }
  return null;
}

const styles = StyleSheet.create({
  gap16: { marginTop: 16 },
});
