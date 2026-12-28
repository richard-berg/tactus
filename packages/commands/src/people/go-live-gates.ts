// Go-live gates (R8, #58). See "People and orgs" in packages/commands/README.md.

export interface GoLiveGate {
  readonly id: string;
  readonly owner: string;
  readonly satisfied: boolean;
}

/**
 * Features that must ship before any org goes live (R8). The task that ships each one flips
 * `satisfied` in the same commit. Review each gate against the shipped feature before merge.
 */
export const GO_LIVE_GATES: readonly GoLiveGate[] = [
  { id: 'notification_preferences', owner: '#88', satisfied: false },
  { id: 'one_click_unsubscribe', owner: '#88', satisfied: false },
  { id: 'open_tracking_setting', owner: '#88', satisfied: false },
];
