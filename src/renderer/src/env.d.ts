import type { Nimbus } from '../../shared/bridge'

declare global {
  interface Window {
    nimbus: Nimbus
  }
}
