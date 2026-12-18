import { coreActions, type CoreActionCall } from '../actions/coreActions'
import type { ActionContext } from '../actions/ActionContext'
import { ConnectionImpairment } from '../services/ConnectionImpairment'
import type { SpeechProvider, TtsStream } from '../services/speech/BaseSpeechProvider'
import { hasAudioEffects, mergeAudioEffects } from '../session/speakHelpers'
import type { ActiveCall, AudioEffects, ClipPlaybackStatus, PlayingClip, SpeakPayload, Unsubscribe } from '../session/types'

import type {
    ConversationDriverConfig,
    ConversationMessage,
    DriverReport,
    DriverSessionDeps,
    DriverState,
    DriverStopReason,
    GenerateTurn,
    HistoryMessage,
} from './types'

const DEFAULT_SILENCE_MS = 4000
// With streaming STT endpoint detection a FINAL transcript already means "the
// speaker stopped" — this is only a small debounce on top, not a second silence window.
const DEFAULT_UTTERANCE_END_MS = 500
const DEFAULT_BARGE_IN_CONFIRM_MS = 400
const SILENCE_EVENT = '[4s of silence]'
// Input of a turn started by interruptTurn() when the remote party said nothing:
// no silence window passed, so history must not claim one did.
const NO_NEW_SPEECH_EVENT = '[no new speech]'
const INTERRUPTED_MARKER = '[interrupted]'

/**
 * Turn-taking machine for a live voice conversation: listens to the remote
 * party through the speech provider, decides when it is the driver's turn
 * (end of utterance, silence), asks `generateTurn` what to do, and executes the
 * chosen action. Handles barge-in (the remote party talking over the driver)
 * and a hard stop after `hardStopSec`.
 */
export class ConversationDriver {
    private readonly call: ActiveCall
    private readonly session: DriverSessionDeps
    private readonly speech: SpeechProvider
    private readonly hardStopMs: number
    private readonly silenceMs: number
    private readonly utteranceEndMs: number
    private readonly bargeInConfirmMs: number
    private readonly defaultSpeechEffects?: AudioEffects

    private outgoingImpairment: ConnectionImpairment | null = null

    private readonly history: HistoryMessage[] = []
    private readonly messages: ConversationMessage[] = []
    private readonly logEntries: Record<string, unknown>[] = []

    private state: DriverState = 'listening'
    private terminated = false
    private hardStopTriggered = false
    private stopReason: DriverStopReason = 'remoteEnded'

    private remoteUtterance = ''
    private silenceTimer: ReturnType<typeof setTimeout> | null = null
    private hardStopTimer: ReturnType<typeof setTimeout> | null = null

    private abortController: AbortController | null = null
    private currentClip: PlayingClip | null = null

    /**
     * Turn ownership token: every turn captures the epoch at its start;
     * barge-in, hard stop and teardown increment it, so a stale (zombie) turn
     * dies at its next checkpoint instead of speaking over a newer turn.
     */
    private turnEpoch = 0

    /**
     * What each speak actually did on the wire, keyed by its turn epoch — a
     * zombie turn whose synthesis finishes late must read ITS OWN outcome,
     * never the outcome of a newer turn.
     */
    private readonly speakOutcomes = new Map<number, ClipPlaybackStatus | 'not-played'>()

    private bargeTimer: ReturnType<typeof setTimeout> | null = null
    private bargeStartTs = 0
    private bargeTokenCount = 0
    private bargeText = ''

    private stopCapture: Unsubscribe | null = null
    private stopTranscript: Unsubscribe | null = null

    private startedAtMs = Date.now()
    private endedAtMs: number | null = null

    private readonly actionCall: ActiveCall
    private readonly generateTurn: GenerateTurn

    constructor (config: ConversationDriverConfig) {
        this.call = config.call
        this.session = config.session
        this.speech = config.speech
        this.hardStopMs = config.hardStopSec * 1000
        this.silenceMs = config.silenceMs ?? DEFAULT_SILENCE_MS
        this.utteranceEndMs = config.utteranceEndMs ?? DEFAULT_UTTERANCE_END_MS
        this.bargeInConfirmMs = config.bargeInConfirmMs ?? DEFAULT_BARGE_IN_CONFIRM_MS
        this.defaultSpeechEffects = config.defaultSpeechEffects
        this.generateTurn = config.generateTurn

        this.actionCall = this.createActionCallFacade()
    }

    public report (): DriverReport {
        const endedAt = this.endedAtMs ?? Date.now()

        return {
            history: [ ...this.history ],
            stopReason: this.stopReason,
            hardStopTriggered: this.hardStopTriggered,
            logEntries: [ ...this.logEntries ],
            startedAt: new Date(this.startedAtMs).toISOString(),
            endedAt: new Date(endedAt).toISOString(),
            durationMs: endedAt - this.startedAtMs,
        }
    }

    /**
     * Runs until the call ends (hangup, hard stop, end(), or remote BYE).
     */
    public async run (): Promise<DriverReport> {
        this.startedAtMs = Date.now()
        await this.start()

        try {
            await this.call.ended
        } finally {
            this.endedAtMs = Date.now()
            await this.stop()
        }

        return this.report()
    }

    private async start (): Promise<void> {
        this.hardStopTimer = setTimeout(() => {
            void this.triggerHardStop()
        }, this.hardStopMs)

        if (hasAudioEffects(this.defaultSpeechEffects)) {
            this.outgoingImpairment = new ConnectionImpairment(this.session.getPage())
            await this.outgoingImpairment.installOutgoing()
            await this.applyOutgoingEffects(this.defaultSpeechEffects)
        }

        await this.speech.startRecording()

        this.stopCapture = this.call.audio.captureRemote((chunk) => {
            void this.speech.writeAudioChunk(chunk).catch((error) => {
                console.error('[ConversationDriver] writeAudioChunk failed:', error)
            })
        })

        this.stopTranscript = this.speech.onTranscript((text, isFinal) => {
            this.onRemoteSpeech(text, Boolean(isFinal))
        })

        this.scheduleTurn(this.silenceMs)
    }

    private async stop (): Promise<void> {
        // Invalidate any in-flight turn so it cannot reschedule after teardown.
        this.turnEpoch++

        if (this.hardStopTimer) {
            clearTimeout(this.hardStopTimer)
            this.hardStopTimer = null
        }

        this.clearSilenceTimer()
        this.resetBargeState()
        this.abortController?.abort()
        this.currentClip?.stop()

        this.stopCapture?.()
        this.stopCapture = null
        this.stopTranscript?.()
        this.stopTranscript = null

        try {
            await this.speech.stopRecording()
        } catch (error) {
            console.error('[ConversationDriver] stopRecording failed:', error)
        }

        if (this.outgoingImpairment) {
            await this.outgoingImpairment.clearOutgoing()
            this.outgoingImpairment = null
        }
    }

    private async applyOutgoingEffects (effects: AudioEffects): Promise<void> {
        if (!this.outgoingImpairment) {
            return
        }

        if (effects.volume !== undefined) {
            await this.outgoingImpairment.setVolume(effects.volume)
        }
        if (effects.noise !== undefined) {
            await this.outgoingImpairment.addNoise(effects.noise)
        }
        if (effects.packetLoss !== undefined) {
            await this.outgoingImpairment.setPacketLoss(effects.packetLoss)
        }
    }

    private createActionCallFacade (): ActiveCall {
        return {
            hangup: () => this.call.hangup(),
            sendDTMF: (digits) => this.call.sendDTMF(digits),
            hold: () => this.call.hold(),
            unhold: () => this.call.unhold(),
            transfer: (target) => this.call.transfer(target),
            speak: (payload) => this.performSpeak(payload),
            audio: this.call.audio,
            ended: this.call.ended,
        }
    }

    private onRemoteSpeech (text: string, isFinal: boolean): void {
        if (this.terminated || text.trim().length === 0) {
            return
        }

        if (this.state === 'thinking' || this.state === 'speaking') {
            this.registerBargeInSpeech(text, isFinal)
            return
        }

        if (isFinal) {
            this.remoteUtterance += text
            this.scheduleTurn(this.utteranceEndMs)
            return
        }

        // Interim transcript — the remote party is still mid-sentence; keep the long window.
        this.scheduleTurn(this.silenceMs)
    }

    private registerBargeInSpeech (text: string, isFinal: boolean, now = Date.now()): void {
        if (text.trim().length === 0) {
            return
        }

        if (this.bargeStartTs === 0) {
            this.bargeStartTs = now
            this.bargeTimer = setTimeout(() => {
                void this.triggerBargeIn()
            }, this.bargeInConfirmMs)
        }

        this.bargeTokenCount += 1
        if (isFinal) {
            this.bargeText += text
        }
    }

    private async triggerBargeIn (): Promise<void> {
        this.bargeTimer = null

        if (this.state !== 'thinking' && this.state !== 'speaking') {
            this.resetBargeState()
            return
        }

        if (this.bargeTokenCount < 2) {
            this.resetBargeState()
            return
        }

        console.log('[ConversationDriver] Barge-in — aborting current turn')
        this.turnEpoch++
        this.abortController?.abort()
        this.currentClip?.stop()

        const carried = this.bargeText.trim()
        this.resetBargeState()
        this.state = 'listening'
        this.remoteUtterance = carried

        // Re-arm unconditionally: even when only interim transcripts confirmed
        // the barge (carried is empty), silence afterwards must still produce a
        // turn. Carried text is a completed utterance — take the fast path.
        this.scheduleTurn(carried ? this.utteranceEndMs : this.silenceMs)
    }

    private resetBargeState (): void {
        if (this.bargeTimer) {
            clearTimeout(this.bargeTimer)
            this.bargeTimer = null
        }
        this.bargeStartTs = 0
        this.bargeTokenCount = 0
        this.bargeText = ''
    }

    private scheduleTurn (delayMs: number, emptyInput = SILENCE_EVENT): void {
        if (this.terminated || this.state !== 'listening') {
            return
        }

        this.clearSilenceTimer()
        this.silenceTimer = setTimeout(() => {
            void this.finalizeTurn(emptyInput)
        }, delayMs)
    }

    private clearSilenceTimer (): void {
        if (this.silenceTimer) {
            clearTimeout(this.silenceTimer)
            this.silenceTimer = null
        }
    }

    private async finalizeTurn (emptyInput: string): Promise<void> {
        this.clearSilenceTimer()

        if (this.terminated || this.state !== 'listening') {
            return
        }

        const epoch = ++this.turnEpoch
        const abortController = new AbortController()
        this.abortController = abortController

        const remoteText = this.remoteUtterance.trim()
        const turnInput = remoteText || emptyInput

        this.remoteUtterance = ''
        this.state = 'thinking'

        this.pushHistory('assistant', turnInput)
        console.log('[ConversationDriver] Turn input:', turnInput)

        try {
            const actionCalls = await this.generateTurn({
                messages: this.messages,
                abortSignal: abortController.signal,
            })

            if (epoch !== this.turnEpoch) {
                return // barged in or torn down while thinking — this turn is stale
            }

            const [ actionCall, ...extraActionCalls ] = actionCalls

            if (!actionCall) {
                throw new Error('The turn produced no action')
            }

            if (extraActionCalls.length > 0) {
                // One action per turn — execute the first, report the rest.
                console.warn(
                    '[ConversationDriver] The turn returned multiple actions, executing only the first:',
                    actionCalls.map((call) => call.toolName)
                )
                this.logEntries.push({
                    type: 'multipleToolCalls',
                    toolNames: actionCalls.map((call) => call.toolName),
                })
            }

            console.log('[ConversationDriver] Action:', actionCall.toolName, actionCall.input)

            await this.executeAction(actionCall)
        } catch (error) {
            if (epoch !== this.turnEpoch || this.isAbortError(error)) {
                return
            }

            console.error(
                '[ConversationDriver] turn failed:',
                error instanceof Error ? error.message : error
            )
            this.stopReason = 'error'
        } finally {
            // Only the turn that still owns the epoch may return the machine to
            // listening — a zombie turn must not reschedule after barge-in/teardown.
            if (epoch === this.turnEpoch && !this.terminated) {
                this.state = 'listening'
                this.scheduleTurn(this.silenceMs)
            }
            if (this.abortController === abortController) {
                this.abortController = null
            }
        }
    }

    /**
     * Dispatches one chosen action to its catalog entry. The input is expected
     * to be validated against the action's zod schema already (e.g. by the LLM
     * SDK), and toolName narrows the input type — no re-parsing, no casts.
     */
    private async executeAction (actionCall: CoreActionCall): Promise<void> {
        const ctx: ActionContext = {
            call: this.actionCall,
            log: (entry) => {
                this.logEntries.push(entry)
            },
        }

        switch (actionCall.toolName) {
            case 'speak': {
                const epoch = this.turnEpoch
                this.state = 'speaking'
                const spoken = actionCall.input.text
                await coreActions.speak.execute(actionCall.input, ctx)
                const outcome = this.speakOutcomes.get(epoch) ?? 'not-played'
                this.speakOutcomes.delete(epoch)
                if (outcome === 'completed') {
                    this.pushHistory('user', spoken)
                } else if (outcome === 'interrupted') {
                    this.pushHistory('user', `${spoken} ${INTERRUPTED_MARKER}`.trim())
                }
                // 'not-played': barge-in landed before the clip started — nothing
                // sounded, so nothing goes to history (history never lies).
                break
            }
            case 'hangup':
                this.terminated = true
                this.stopReason = 'hangup'
                await coreActions.hangup.execute(actionCall.input, ctx)
                break
            case 'wait':
                await coreActions.wait.execute(actionCall.input)
                this.pushHistory('user', '(waited)')
                break
            case 'sendDtmf':
                await coreActions.sendDtmf.execute(actionCall.input, ctx)
                this.pushHistory('user', `(sent DTMF: ${actionCall.input.digits})`)
                break
        }
    }

    private async performSpeak (payload: SpeakPayload): Promise<void> {
        const epoch = this.turnEpoch
        this.speakOutcomes.set(epoch, 'not-played')

        const effects = mergeAudioEffects(this.defaultSpeechEffects, payload.effects)

        try {
            if (effects) {
                await this.applyOutgoingEffects(effects)
            }

            if (this.speech.textToSpeechStream) {
                // Streaming path: audio starts sounding on the first TTS chunk.
                await this.speakViaStream(this.speech.textToSpeechStream(payload.text), epoch)
                return
            }

            const dataUrl = await this.session.getActionsExecutor().synthesizeToDataUrl(payload.text)

            if (epoch !== this.turnEpoch) {
                return // barged in or torn down while synthesizing — never start the clip
            }

            const clip = this.call.audio.playClip(dataUrl)
            this.currentClip = clip

            try {
                const result = await clip.done
                this.speakOutcomes.set(epoch, result.status)
            } finally {
                if (this.currentClip === clip) {
                    this.currentClip = null
                }
            }
        } finally {
            if (effects && this.defaultSpeechEffects) {
                await this.applyOutgoingEffects(this.defaultSpeechEffects)
            }
        }
    }

    private async speakViaStream (stream: TtsStream, epoch: number): Promise<void> {
        const startedAt = Date.now()
        const clip = this.call.audio.openPcmStream(stream.sampleRate)
        this.currentClip = clip

        let appendedAny = false

        try {
            try {
                // Breaking out of the loop cancels the provider stream
                // (the generator's cleanup closes the TTS socket).
                for await (const chunk of stream.chunks) {
                    if (epoch !== this.turnEpoch) {
                        break // barged in or torn down — stop pumping audio
                    }

                    await clip.append(chunk)

                    if (!appendedAny) {
                        appendedAny = true
                        console.log(`[ConversationDriver] first TTS chunk playing after ${Date.now() - startedAt}ms`)
                    }
                }

                if (epoch === this.turnEpoch) {
                    await clip.end()
                } else {
                    clip.stop()
                }
            } catch (error) {
                clip.stop()
                throw error
            }

            const result = await clip.done

            if (appendedAny) {
                this.speakOutcomes.set(epoch, result.status)
            }
            // Nothing was appended → keep 'not-played': no audio ever sounded.
        } finally {
            if (this.currentClip === clip) {
                this.currentClip = null
            }
        }
    }

    /**
     * Ends the call from outside the turn loop (e.g. an application-side
     * decision): drops the in-flight turn and hangs up, like the hard stop.
     */
    public async end (reason: string): Promise<void> {
        await this.terminate('appEnded', {
            type: 'appEnded',
            reason,
        })
    }

    /**
     * Drops the in-flight turn (thinking or speaking) and starts a new one at
     * once, so the decider acts on state changed outside the turn loop.
     */
    public interruptTurn (): void {
        if (this.terminated) {
            return
        }

        this.turnEpoch++
        this.abortController?.abort()
        this.currentClip?.stop()
        this.resetBargeState()
        this.state = 'listening'
        this.scheduleTurn(0, NO_NEW_SPEECH_EVENT)
    }

    private async triggerHardStop (): Promise<void> {
        if (this.terminated) {
            return
        }

        console.log('[ConversationDriver] Hard stop — max call duration reached')
        this.hardStopTriggered = true
        await this.terminate('hardStop', { type: 'hardStop' })
    }

    private async terminate (stopReason: DriverStopReason, logEntry: Record<string, unknown>): Promise<void> {
        if (this.terminated) {
            return
        }

        this.terminated = true
        this.stopReason = stopReason
        this.logEntries.push(logEntry)

        this.turnEpoch++
        this.abortController?.abort()
        this.currentClip?.stop()

        try {
            await this.call.hangup()
        } catch (error) {
            console.error(`[ConversationDriver] hangup on ${stopReason} failed:`, error)
        }
    }

    private pushHistory (role: HistoryMessage['role'], content: string): void {
        this.history.push({
            role,
            content,
        })
        // The decider plays the driven side: remote speech is external "user"
        // input to it, the driver's own actions are its "assistant" turns.
        const deciderRole: ConversationMessage['role'] = role === 'user' ? 'assistant' : 'user'
        this.messages.push({
            role: deciderRole,
            content,
        })
    }

    private isAbortError (error: unknown): boolean {
        if (!(error instanceof Error)) {
            return false
        }

        return error.name === 'AbortError' || error.message.includes('aborted')
    }
}
