// Slice 4 (WF-a): Multi-stage gated workflow HTTP methods on AgentClient (kept off client.ts size cap).
import type {
  WorkflowActionBody,
  WorkflowActionKind,
  WorkflowActionResponse,
  WorkflowResponse,
  WorkflowStage,
  WorkflowState,
  WorkflowTask,
  WorkflowTaskStatus,
} from '@ode/core'
import { PresetClientMethods } from './client-presets'

export type {
  WorkflowActionBody,
  WorkflowActionKind,
  WorkflowActionResponse,
  WorkflowResponse,
  WorkflowStage,
  WorkflowState,
  WorkflowTask,
  WorkflowTaskStatus,
}

export abstract class WorkflowClientMethods extends PresetClientMethods {
  sessionWorkflow(id: string) {
    return this.req<WorkflowResponse>('GET', `/api/sessions/${encodeURIComponent(id)}/workflow`)
  }

  workflowAction(id: string, body: WorkflowActionBody) {
    return this.req<WorkflowActionResponse>('POST', `/api/sessions/${encodeURIComponent(id)}/workflow/action`, body)
  }
}
