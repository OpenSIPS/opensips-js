import fs from 'node:fs'

import TestScenariosBuilder from './services/TestScenariosBuilder'
import type { TestScenarios } from './types/intex'
import env from './env'
import { validateTestScenarios } from './schema/scenarios.schema'
import path from 'path'
import QrynClient from './services/QrynClient'

export default class CallTestScenarios extends TestScenariosBuilder {
    private qrynClient = new QrynClient('CallTestScenarios')

    /**
     * @param scenarioPath - path to the JSON scenario file; defaults to the
     *                       SAMPLETOEXECUTE environment variable.
     */
    constructor (private readonly scenarioPath?: string) {
        super()
    }

    getInitialContext () {
        return {}
    }

    async init (): Promise<TestScenarios> {
        const sampleFile = this.scenarioPath ?? env.SAMPLETOEXECUTE

        if (!sampleFile) {
            throw new Error('No scenario file: pass a path to CallTestScenarios or set SAMPLETOEXECUTE')
        }

        const samplePath = path.resolve(sampleFile)

        // Check if the file exists
        if (!fs.existsSync(samplePath)) {
            throw new Error(`Sample file not found: ${samplePath}`)
        }

        // Read the file content
        const fileContent = fs.readFileSync(samplePath, 'utf-8')

        try {
            // Validate the JSON content against our schema
            // This will return properly typed TestScenarios that match the interface
            const scenarios: TestScenarios = validateTestScenarios(fileContent)
            await this.qrynClient.log('Successfully loaded and validated test scenarios', { samplePath })

            // Return the validated scenarios
            return scenarios
        } catch (error) {
            await this.qrynClient.error('Test scenario validation failed', {
                error: error instanceof Error ? error.message : String(error)
            })
            throw new Error('Invalid test scenario format. See error details above.')
        }
    }
}
