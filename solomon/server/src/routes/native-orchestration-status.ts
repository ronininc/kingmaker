import { Router } from 'express';
import { getConnectivityStatus } from '../runtime/internet-governance.js';
import { getNativeControlFoundationStatus } from '../runtime/native-control/macos-control-foundation.js';
import { getSovereignVoiceFoundationStatus } from '../runtime/native-control/sovereign-voice-foundation.js';
import { sharedLocalDeviceFallbackRuntime } from '../runtime/local-device-fallback-orchestration.js';
import { listCapabilitySkills } from '../runtime/capability-skill-registry.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';

export const nativeOrchestrationStatusRouter = Router();

nativeOrchestrationStatusRouter.get('/', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  const internet = getConnectivityStatus(tenantId);
  const control = getNativeControlFoundationStatus();
  const voice = getSovereignVoiceFoundationStatus();
  const deviceFallback = sharedLocalDeviceFallbackRuntime.readiness(tenantId);
  const skills = listCapabilitySkills(tenantId);
  const registeredSkills = skills.filter((skill) => skill.status === 'REGISTERED' && skill.integrityValid).length;

  res.json({
    ok: true,
    data: {
      tenantId,
      overallState: internet.internetAccessEnabled && control.foundationState === 'LIVE'
        ? 'GOVERNED_NATIVE_READY'
        : 'PARTIAL_OR_CONFIG_REQUIRED',
      internet: {
        permissionEnabled: internet.internetAccessEnabled,
        validated: internet.internetValidated,
        actuallyUsed: internet.internetActuallyUsed,
        state: internet.internetAcquisitionState,
        nativeProviderTokenRequired: false,
      },
      device: {
        platform: control.platform,
        supported: control.supported,
        state: control.foundationState,
        capabilities: control.capabilities.map((item) => ({ id: item.id, state: item.state, reason: item.reason })),
        hiddenControl: false,
        rootConfirmationRequired: true,
      },
      voice: {
        sttState: voice.sttState,
        ttsState: voice.ttsState,
        wakeState: voice.wakeState,
        providerTokenRequired: false,
        rawAudioRetained: false,
      },
      orchestration: {
        missionRuntime: true,
        evidenceCapture: true,
        applicationAwareness: true,
        governedHostMutation: true,
        connectorTransports: true,
        universalSkillRegistry: true,
        registeredSkills,
        localFallback: deviceFallback.allowlistedApps,
      },
      boundaries: {
        noHiddenInternet: true,
        noAmbientDeviceMutation: true,
        noBackgroundSend: true,
        unsupportedDriversFailClosed: true,
        productionFinancialAuthoritySeparate: true,
      },
    },
  });
});
