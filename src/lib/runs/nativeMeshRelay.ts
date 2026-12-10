import { WebPlugin, registerPlugin, type Plugin, type PluginListenerHandle } from '@capacitor/core';

export interface MeshRelayAvailability {
  available: boolean;
  permissionsGranted: boolean;
  extendedAdvertisingSupported?: boolean;
  advertising: boolean;
  scanning: boolean;
}

export interface PeerBeaconReceivedEvent {
  wire: string;
  rssi?: number;
  receivedAtMs: number;
}

export interface MeshRelayPluginInterface extends Plugin {
  isAvailable(): Promise<MeshRelayAvailability>;
  requestRelayPermissions(): Promise<{ granted: boolean }>;
  startRelay(options: { beaconWire?: string; intervalMs?: number }): Promise<{
    started: boolean;
    scanning?: boolean;
    advertising?: boolean;
    reason?: string;
  }>;
  updateBeacon(options: { beaconWire: string; intervalMs?: number }): Promise<{ updated: boolean }>;
  stopRelay(): Promise<{ stopped: boolean }>;
  addListener(
    eventName: 'peerBeaconReceived',
    listenerFunc: (event: PeerBeaconReceivedEvent) => void,
  ): Promise<PluginListenerHandle>;
  removeAllListeners(): Promise<void>;
}

class MeshRelayWeb extends WebPlugin implements MeshRelayPluginInterface {
  async isAvailable(): Promise<MeshRelayAvailability> {
    return {
      available: false,
      permissionsGranted: false,
      extendedAdvertisingSupported: false,
      advertising: false,
      scanning: false,
    };
  }

  async requestRelayPermissions(): Promise<{ granted: boolean }> {
    return { granted: false };
  }

  async startRelay(): Promise<{ started: boolean; reason: string }> {
    return { started: false, reason: 'web_unsupported' };
  }

  async updateBeacon(): Promise<{ updated: boolean }> {
    return { updated: false };
  }

  async stopRelay(): Promise<{ stopped: boolean }> {
    return { stopped: true };
  }
}

export const MeshRelay = registerPlugin<MeshRelayPluginInterface>('MeshRelay', {
  web: () => Promise.resolve(new MeshRelayWeb()),
});
