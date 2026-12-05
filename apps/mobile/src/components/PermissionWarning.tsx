import type { StyleProp, ViewStyle } from 'react-native';

import { useNav } from '../nav/nav';
import { Notice } from './StateView';

/** Said under a list when something set to Auto-trade can't trade for want of the auto-trading permission. */
export function PermissionWarning({ style }: { style?: StyleProp<ViewStyle> }) {
  const { push } = useNav();
  return (
    <Notice
      tone="warn"
      title="Auto-trades are blocked"
      body="Something here is set to Auto-trade, and the auto-trading permission doesn't cover it. Turn the permission on, or switch it to Approve each trade."
      action={{ label: 'Turn on auto-trading', onPress: () => push({ name: 'permission' }) }}
      live={false}
      style={[{ marginTop: 8 }, style]}
    />
  );
}
