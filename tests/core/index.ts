/**
 * @opensips-js/test-core — a testing framework for SIP/WebRTC calls made with
 * opensips-js. Two ways to write tests:
 *  - declarative scenarios (JSON files or the TestScenariosBuilder API), run by
 *    ScenarioManager / CallTestScenarios;
 *  - programmatic calls through CallSession / ActiveCall, optionally driven by
 *    the ConversationDriver turn-taking machine.
 */

// --- Programmatic calls ---------------------------------------------------------
export { default as CallSession, createCallSession } from './session/CallSession'
export { hasAudioEffects, mergeAudioEffects } from './session/speakHelpers'
export { getDefaultExpectations } from './session/defaultExpectations'
export {
    callEndInfoSchema,
    type ActiveCall,
    type CallEndInfo,
    type CallSession as CallSessionApi,
    type ClipPlaybackResult,
    type ClipPlaybackStatus,
    type PcmStreamClip,
    type PlayingClip,
    type SessionConfig,
    type SessionEvent,
    type SipCredentials,
    type Unsubscribe,
    type WebRTCMetricsReport,
} from './session/types'

// --- Conversation (turn-taking) ---------------------------------------------------
export { ConversationDriver } from './conversation/ConversationDriver'
export type {
    ConversationDriverConfig,
    ConversationDriverOptions,
    ConversationMessage,
    DriverReport,
    DriverSessionDeps,
    DriverState,
    DriverStopReason,
    GenerateTurn,
    HistoryMessage,
    HistoryRole,
} from './conversation/types'

// --- Actions available to a conversation driver ---------------------------------
export * from './actions'

// --- Speech (TTS/STT) -------------------------------------------------------------
export {
    BaseSpeechProvider,
    resolveSpeechProvider,
    type SpeechProvider,
    type SpeechProviderInput,
    type TextToSpeechResult,
    type TranscriptListener,
    type TranscriptUnsubscribe,
    type TtsStream,
} from './services/speech/BaseSpeechProvider'

// --- Declarative scenarios (JSON / builder) ---------------------------------------
export { default as TestScenariosBuilder } from './services/TestScenariosBuilder'
export { default as ScenarioManager } from './services/ScenarioManager'
export { default as TestExecutor } from './services/TestExecutor'
export { default as SharedEventCoordinator } from './services/SharedEventCoordinator'
export { default as CallTestScenarios } from './definition'
export { testScenariosSchema, validateTestScenarios, validateTestScenariosSafe } from './schema/scenarios.schema'
export { declarativePayloadSchemas, parseDeclarativePayload } from './schema/actionPayloads.schema'
export * from './types/actions'
export type * from './types/events'
export type { TestContext, TestScenario, TestScenarios } from './types/intex'

// --- Network and audio impairment -------------------------------------------------
export {
    ConnectionImpairment,
    clearImpairmentGraph,
    clearOutgoingImpairmentGraph,
    installImpairmentGraph,
    installOutgoingImpairmentGraph,
} from './services/ConnectionImpairment'

// --- Metrics, telemetry, logging ----------------------------------------------------
export { default as WebRTCMetricsAnalyzer, type AverageMetrics } from './services/WebRTCMetricsAnalyzer'
export {
    WebRTCMetricsCollector,
    collectWebRTCMetricsFromPage,
    installWebRTCMetricsAnalyze,
    type AudioMetrics,
    type CallMetric,
    type CallMetricsData,
    type ConnectionMetrics,
    type WebRTCMetricsSnapshot,
} from './services/WebRTCMetricsCollector'
export { WebRTCMetricsSender, type WebRTCMetricsData } from './services/WebRTCMetricsSender'
export { TelemetryService, type TelemetryEventAttributes } from './services/TelemetryService'
export { default as QrynClient, type LogEntry } from './services/QrynClient'

// --- Configuration and helpers ------------------------------------------------------
export { parseEnv, type EnvConfig } from './env'
export { waitMs } from './helpers'
export { Selectors, type PageSelectors, type SelectorsInterface } from './src/selectors'
