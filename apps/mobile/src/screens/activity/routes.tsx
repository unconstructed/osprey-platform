import type { ReactNode } from 'react';

import { ActivityEntryScreen } from './ActivityEntryScreen';
import { ActivityScreen } from './ActivityScreen';

// The Activity tab's screens: its routes and their params. Push one from any tab with useNav().push(route).

export type ActivityRoute =
  | { name: 'activity' }
  | { name: 'activityEntry'; id: string };

/** Every route name of this tab: the app finds a route's screen by these. Add new routes here and below. */
export const ACTIVITY_ROUTES = { activity: true, activityEntry: true } satisfies Record<ActivityRoute['name'], true>;

export function renderActivityRoute(route: ActivityRoute): ReactNode {
  switch (route.name) {
    case 'activity':
      return <ActivityScreen />;
    case 'activityEntry':
      return <ActivityEntryScreen id={route.id} />;
  }
}
