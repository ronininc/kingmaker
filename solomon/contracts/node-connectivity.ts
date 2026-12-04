// Ronin / Solomon — Node Connectivity Contract v1
// Universal connectivity profile for Solomon and Kingmaker nodes.
// Fabrication remains parked for launch; this contract only defines transport capability.

export type RoninNodeType =
  | 'PHONE_CONTROLLER'
  | 'DESKTOP_WORKER'
  | 'KINGMAKER_MOBILE'
  | 'SOLOMON_PWA'
  | 'HUD_NODE'
  | 'VEHICLE_NODE'
  | 'PROJECTION_NODE'
  | 'SERVER_NODE'
  | 'FUTURE_NODE';

export type NodeTransport = 'LOCAL_DEVICE' | 'BLUETOOTH' | 'WIFI' | 'CELLULAR' | 'ETHERNET' | 'SATELLITE' | 'DEFERRED_QUEUE';

export type NodeConnectivityStatus = 'AVAILABLE' | 'UNAVAILABLE' | 'OPTIONAL' | 'DEGRADED';

export interface NodeTransportCapability {
  transport: NodeTransport;
  status: NodeConnectivityStatus;
  priority: number;
  purposePlain: string;
}

export interface NodeConnectivityProfileV1 {
  schemaVersion: '1.0';
  nodeType: RoninNodeType;
  displayName: string;
  transports: NodeTransportCapability[];
  supportsLocalPairing: boolean;
  supportsOfflineQueue: boolean;
  supportsStoreAndForwardSync: boolean;
  mayOperateWithoutInternet: boolean;
  mayUseCellularIfSimExists: boolean;
  notesPlain: string;
}

export const DEFAULT_TRANSPORT_PRIORITY: NodeTransport[] = [
  'LOCAL_DEVICE',
  'BLUETOOTH',
  'WIFI',
  'CELLULAR',
  'ETHERNET',
  'SATELLITE',
  'DEFERRED_QUEUE',
];

export function createTransportCapability(input: {
  transport: NodeTransport;
  status: NodeConnectivityStatus;
  purposePlain: string;
}): NodeTransportCapability {
  return {
    transport: input.transport,
    status: input.status,
    priority: DEFAULT_TRANSPORT_PRIORITY.indexOf(input.transport) + 1,
    purposePlain: input.purposePlain,
  };
}

export function nodeCanUseTransport(profile: NodeConnectivityProfileV1, transport: NodeTransport): boolean {
  return profile.transports.some((item) => item.transport === transport && item.status === 'AVAILABLE');
}

export function selectBestAvailableTransport(profile: NodeConnectivityProfileV1): NodeTransport {
  const available = profile.transports
    .filter((item) => item.status === 'AVAILABLE')
    .sort((a, b) => a.priority - b.priority);

  return available[0]?.transport ?? 'DEFERRED_QUEUE';
}

export const PHONE_CONTROLLER_CONNECTIVITY: NodeConnectivityProfileV1 = {
  schemaVersion: '1.0',
  nodeType: 'PHONE_CONTROLLER',
  displayName: 'Phone Controller',
  transports: [
    createTransportCapability({ transport: 'LOCAL_DEVICE', status: 'AVAILABLE', purposePlain: 'Run local phone controller state and queue.' }),
    createTransportCapability({ transport: 'BLUETOOTH', status: 'AVAILABLE', purposePlain: 'Pair with HUDs, wearables, and nearby nodes.' }),
    createTransportCapability({ transport: 'WIFI', status: 'AVAILABLE', purposePlain: 'Use local network and internet when available.' }),
    createTransportCapability({ transport: 'CELLULAR', status: 'AVAILABLE', purposePlain: 'Use carrier network when SIM or eSIM exists.' }),
    createTransportCapability({ transport: 'DEFERRED_QUEUE', status: 'AVAILABLE', purposePlain: 'Queue commands when no transport is available.' }),
  ],
  supportsLocalPairing: true,
  supportsOfflineQueue: true,
  supportsStoreAndForwardSync: true,
  mayOperateWithoutInternet: true,
  mayUseCellularIfSimExists: true,
  notesPlain: 'Phone is the primary mobile controller and relay. It may use cellular as first-class transport when carrier access exists.',
};

export const DESKTOP_WORKER_CONNECTIVITY: NodeConnectivityProfileV1 = {
  schemaVersion: '1.0',
  nodeType: 'DESKTOP_WORKER',
  displayName: 'Desktop Worker',
  transports: [
    createTransportCapability({ transport: 'LOCAL_DEVICE', status: 'AVAILABLE', purposePlain: 'Run local worker tasks, CodaGen, databases, and queue execution.' }),
    createTransportCapability({ transport: 'WIFI', status: 'AVAILABLE', purposePlain: 'Use local network and internet when available.' }),
    createTransportCapability({ transport: 'ETHERNET', status: 'OPTIONAL', purposePlain: 'Use wired network when present.' }),
    createTransportCapability({ transport: 'BLUETOOTH', status: 'OPTIONAL', purposePlain: 'Pair with nearby controllers or accessories where supported.' }),
    createTransportCapability({ transport: 'CELLULAR', status: 'OPTIONAL', purposePlain: 'Use cellular if hardware and SIM/eSIM exist.' }),
    createTransportCapability({ transport: 'DEFERRED_QUEUE', status: 'AVAILABLE', purposePlain: 'Queue work when disconnected.' }),
  ],
  supportsLocalPairing: true,
  supportsOfflineQueue: true,
  supportsStoreAndForwardSync: true,
  mayOperateWithoutInternet: true,
  mayUseCellularIfSimExists: true,
  notesPlain: 'Desktop is the primary local worker. Internet expands capability; local execution preserves sovereignty.',
};

export const HUD_NODE_CONNECTIVITY: NodeConnectivityProfileV1 = {
  schemaVersion: '1.0',
  nodeType: 'HUD_NODE',
  displayName: 'HUD Node',
  transports: [
    createTransportCapability({ transport: 'BLUETOOTH', status: 'AVAILABLE', purposePlain: 'Primary low-power link to phone controller.' }),
    createTransportCapability({ transport: 'WIFI', status: 'AVAILABLE', purposePlain: 'Higher-bandwidth local or internet communication when available.' }),
    createTransportCapability({ transport: 'CELLULAR', status: 'OPTIONAL', purposePlain: 'Independent long-range communication if SIM/eSIM exists.' }),
    createTransportCapability({ transport: 'DEFERRED_QUEUE', status: 'AVAILABLE', purposePlain: 'Queue commands when no relay exists.' }),
  ],
  supportsLocalPairing: true,
  supportsOfflineQueue: true,
  supportsStoreAndForwardSync: true,
  mayOperateWithoutInternet: true,
  mayUseCellularIfSimExists: true,
  notesPlain: 'HUD is a voice-first display/audio/sensor node. It should relay through phone first but may operate independently if cellular exists.',
};
