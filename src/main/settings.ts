import { methods, type ClientConnection, type SessionConfigOption, type SessionModeState } from '@agentclientprotocol/sdk/unstable'
import type { Choice, Configuration, Setting, Settings } from '../shared/bridge'

type Option = Choice['options'][number]

export function isReadOnly({ value, name }: Option) {
  return /read[- ]?only/i.test(value) || /read[- ]?only/i.test(name)
}

// Claude and Antigravity have no read-only mode. Plan is the one that doesn't edit files.
export function readOnlyMode(options: Option[]) {
  return options.find(isReadOnly) ?? options.find(option => option.value === 'plan')
}

// Prefer configOptions when both ACP APIs are present. Older agents publish
// their mode catalog separately and accept session/set_mode.
export class SessionSettings {
  private configIds = new Map<Setting, string>()
  private modes?: SessionModeState | null
  value: Settings = {}

  constructor(private readonly publish: (settings: Settings) => void) {}

  read(config: SessionConfigOption[], modes = this.modes) {
    this.modes = modes
    this.configIds.clear()
    const settings: Settings = {}
    if (modes) {
      settings.mode = {
        current: modes.currentModeId,
        options: modes.availableModes.map(({ id, name, description }) => ({
          value: id, name, description: description ?? undefined
        }))
      }
    }
    for (const option of config) {
      const key = option.category ?? option.id
      if (option.type !== 'select' || (key !== 'model' && key !== 'thought_level' && key !== 'mode')) continue
      const choices = option.options.flatMap(item => 'options' in item ? item.options : [item])
      settings[key] = {
        current: option.currentValue,
        options: choices.map(({ value, name, description }) => ({ value, name, description: description ?? undefined }))
      }
      this.configIds.set(key, option.id)
    }
    this.value = settings
    this.publish(settings)
  }

  mode(current: string) {
    if (this.modes) this.modes = { ...this.modes, currentModeId: current }
    this.value = { ...this.value, mode: { current, options: this.value.mode?.options ?? [] } }
    this.publish(this.value)
  }

  async change(connection: ClientConnection, sessionId: string, { setting, value }: NonNullable<Configuration['change']>) {
    const configId = this.configIds.get(setting)
    if (!this.value[setting]?.options.some(option => option.value === value)) {
      throw new Error('That option is unavailable for this session.')
    }
    const options = { cancellationSignal: AbortSignal.timeout(30_000), stopWaitingOnCancel: true }
    if (setting === 'mode' && !configId) {
      const previous = this.value.mode
      await connection.agent.request(methods.agent.session.setMode, { sessionId, modeId: value }, options)
      // A current_mode_update may already have reported the actual applied mode.
      if (this.value.mode === previous) this.mode(value)
    } else if (configId) {
      const result = await connection.agent.request(methods.agent.session.setConfigOption, {
        sessionId, configId, value
      }, options)
      this.read(result.configOptions)
    }
  }
}
