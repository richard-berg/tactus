import { liveMailReadiness } from '@tactus/notify';
// Go-live gates (R8, #58). See "People and orgs" in packages/commands/README.md.

export interface GoLiveGate {
  readonly id: string;
  readonly owner: string;
  readonly satisfied: boolean;
}

// #88 removes each missing feature only when the corresponding gate ships.
const { missing } = liveMailReadiness();
export const GO_LIVE_GATES: readonly GoLiveGate[] = [
  {
    id: 'notification_preferences',
    owner: '#88',
    satisfied: !missing.includes('preferences'),
  },
  {
    id: 'one_click_unsubscribe',
    owner: '#88',
    satisfied: !missing.includes('unsubscribe'),
  },
  {
    id: 'open_tracking_setting',
    owner: '#88',
    satisfied: !missing.includes('open_tracking'),
  },
];
