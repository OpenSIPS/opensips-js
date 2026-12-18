import type { Page } from 'playwright'

import type { CoreActionCall } from '../actions/coreActions'
import type { SpeechProvider } from '../services/speech/BaseSpeechProvider'
import type { ActiveCall, AudioEffects } from '../session/types'

export type DriverState = 'listening' | 'thinking' | 'speaking'

export type HistoryRole = 'user' | 'assistant'

/**
 * Transcript entry. `user` is the driven side (what the driver said or did),
 * `assistant` is the remote party (what was heard on the call).
 */
export interface HistoryMessage {
    role: HistoryRole
    content: string
}

/**
 * The same conversation from the decider's point of view: `assistant` is what
 * the driver said or did, `user` is what the remote party said. This is the
 * shape chat LLM APIs expect when the LLM plays the driven side.
 */
export interface ConversationMessage {
    role: HistoryRole
    content: string
}

export type DriverStopReason =
    | 'hangup'
    | 'hardStop'
    | 'appEnded'
    | 'remoteEnded'
    | 'error'

export interface DriverReport {
    history: HistoryMessage[]
    stopReason: DriverStopReason
    hardStopTriggered: boolean
    logEntries: Record<string, unknown>[]
    /** ISO timestamps and wall-clock duration of the driver run (call timings). */
    startedAt: string
    endedAt: string
    durationMs: number
}

export interface ConversationDriverOptions {
    /** Pure silence (no transcripts at all) before triggering a turn, ms. */
    silenceMs?: number
    /** Pause after a FINAL transcript before triggering a turn, ms — the fast path. */
    utteranceEndMs?: number
    /** Sustained remote speech during thinking/speaking before barge-in, ms. */
    bargeInConfirmMs?: number
}

/** The slice of CallSession the driver actually uses (structural, fakeable in unit tests). */
export interface DriverSessionDeps {
    getPage (): Page
    getActionsExecutor (): { synthesizeToDataUrl (text: string): Promise<string> }
}

/**
 * Decides one turn: the conversation so far in, the next action(s) out. Plug
 * in anything here — an LLM, a script, a rule engine. Only the first returned
 * action is executed (one action per turn). Must reject on `abortSignal`.
 */
export type GenerateTurn = (args: {
    messages: ConversationMessage[]
    abortSignal: AbortSignal
}) => Promise<CoreActionCall[]>

export interface ConversationDriverConfig extends ConversationDriverOptions {
    call: ActiveCall
    session: DriverSessionDeps
    speech: SpeechProvider
    /** Maximum duration of the conversation; the driver hangs up when it is reached. */
    hardStopSec: number
    /** Default outgoing audio effects for every utterance of the driver. */
    defaultSpeechEffects?: AudioEffects
    /** Decides what the driver does on each turn. */
    generateTurn: GenerateTurn
}
