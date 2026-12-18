import type { ActionContext } from './ActionContext'
import {
    hangupPayloadSchema,
    sendDtmfPayloadSchema,
    speakPayloadSchema,
    waitPayloadSchema,
    type HangupPayload,
    type SendDtmfPayload,
    type SpeakPayload,
    type WaitPayload,
} from './schemas/runnerPayloads.schema'

/**
 * SSOT action catalog: description + zod schema + execute, one entry per
 * action. Payload types are inferred from the schemas, so schema↔type drift is
 * impossible by construction. A conversation driver (or anything that decides
 * what to do next, e.g. an LLM) picks one of these actions per turn.
 */
export const coreActions = {
    speak: {
        description: 'Say something to the other party out loud.',
        params: speakPayloadSchema,
        execute: (input: SpeakPayload, ctx: ActionContext): Promise<void> => ctx.call.speak(input),
    },
    sendDtmf: {
        description: 'Send touch-tone digits, for example to navigate an IVR menu.',
        params: sendDtmfPayloadSchema,
        execute: (input: SendDtmfPayload, ctx: ActionContext): Promise<void> => ctx.call.sendDTMF(input.digits),
    },
    hangup: {
        description: 'End the call when the conversation is finished or cannot progress.',
        params: hangupPayloadSchema,
        execute: async (input: HangupPayload, ctx: ActionContext): Promise<void> => {
            ctx.log({
                type: 'hangupReason',
                reason: input.reason,
            })
            await ctx.call.hangup()
        },
    },
    wait: {
        description: 'Stay silent and listen without taking another action for a short time.',
        params: waitPayloadSchema,
        execute: (input: WaitPayload): Promise<void> =>
            new Promise((resolve) => setTimeout(resolve, input.durationMs)),
    },
}

export type CoreActionName = keyof typeof coreActions

/**
 * One chosen action: its name and its validated input. The field names match
 * the tool calls of common LLM SDKs (e.g. the Vercel AI SDK), so their static
 * tool calls can be passed through as they are.
 */
export type CoreActionCall = {
    [K in CoreActionName]: {
        toolName: K
        input: Parameters<typeof coreActions[K]['execute']>[0]
    }
}[CoreActionName]
