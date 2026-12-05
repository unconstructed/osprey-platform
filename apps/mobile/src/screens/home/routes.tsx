import type { ReactNode } from 'react';

import { ApprovalsScreen } from './ApprovalsScreen';
import { HomeScreen } from './HomeScreen';
import { InboxScreen } from './InboxScreen';

// The Home tab's screens: its routes and their params. Push one from any tab with useNav().push(route). Other tabs push 'approvals' and 'inbox' too.

export type HomeRoute =
  | { name: 'home' }
  | { name: 'approvals' }
  | { name: 'inbox' };

/** Every route name of this tab: the app finds a route's screen by these. Add new routes here and below. */
export const HOME_ROUTES = { home: true, approvals: true, inbox: true } satisfies Record<HomeRoute['name'], true>;

export function renderHomeRoute(route: HomeRoute): ReactNode {
  switch (route.name) {
    case 'home':
      return <HomeScreen />;
    case 'approvals':
      return <ApprovalsScreen />;
    case 'inbox':
      return <InboxScreen />;
  }
}
