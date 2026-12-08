import { ACTION_TYPES } from '../types/actions'

/**
 * Events handled per CallSession (SIP frames + action-completion events).
 * Cross-scenario coordination (customSharedEvent / waitUntil) uses
 * SharedEventCoordinator on the ScenarioManager test run — not session-local.
 *
 * Matching is exact: a shared event such as `hold_ended` must not be routed
 * to the session bus just because it starts with the `hold` action name.
 */
const SIP_LOCAL_EVENTS = [
    'incoming',
    'callConfirmed',
    'callCancelled',
    'callEnded',
    'callUpdated',
    'messageReceived',
    'optionsReceived',
    'callReferred',
    'infoReceived',
    'notificationReceived',
] as const

const SESSION_LOCAL_EVENTS: ReadonlySet<string> = new Set<string>([
    // Emitted by CallSession once the page is ready.
    'ready',
    // Emitted by TestExecutor after each action, except `wait`.
    ...ACTION_TYPES.filter((actionType) => actionType !== 'wait'),
    // Mapped from incoming SIP frames (SIP_EVENT_MAP in CallSession).
    ...SIP_LOCAL_EVENTS,
])

export function isSessionLocalEvent (eventName: string): boolean {
    return SESSION_LOCAL_EVENTS.has(eventName)
}
