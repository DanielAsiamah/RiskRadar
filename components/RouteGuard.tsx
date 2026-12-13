import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  ArrowLeft,
  Bus,
  Car,
  Clock3,
  Crosshair,
  Footprints,
  LockKeyhole,
  MapPin,
  Navigation,
  ShieldAlert,
  Sparkles,
} from 'lucide-react-native';
import tw from 'twrnc';

import {
  getRouteGuardStatus,
  refreshRouteGuardRisk,
  scanRouteGuard,
  type RouteGuardRiskLevel,
  type RouteGuardScan,
  type RouteGuardScanInput,
  type RouteGuardStatus,
  type RouteGuardTravelMode,
} from '../api/route-guard';
import { formatRouteGuardAlert } from '../route-guard/presentation';
import { routeGuardAccessState, shouldRecordRouteUsage } from '../route-guard/access';
import { evaluateRouteApproachAlert, type RouteApproachAlert } from '../route-guard/alerts';
import { applyRouteLiveRefresh, startRouteRiskPolling } from '../route-guard/refresh';
import { describeRouteLiveData, type RouteLiveData } from '../route-guard/live-data';
import { readJourneyLocation, watchJourneyLocation } from '../route-guard/location-device';
import { requestRouteNotificationPermission, sendRouteApproachNotification } from '../route-guard/notification-device';
import { readBackgroundRoute, startBackgroundRoute, stopBackgroundRoute } from '../route-guard/background-device';
import type { RouteBackgroundState } from '../route-guard/background';
import { summarizeRouteProgress, type RouteGuardProgressSummary } from '../route-guard/progress';
import CrimeMapCanvas from './CrimeMapCanvas';
import { membershipColors, membershipStyles } from './membershipStyles';
import type { MapCoordinate, RouteMapRiskSample } from './map-types';
import type { LiveIncidentMapMarker } from '../live-incidents/types';

interface RouteGuardProps {
  premium: boolean;
  routeScansUsed: number;
  usageReady: boolean;
  onUsageChange(nextUsed: number): Promise<void> | void;
  onBack(): void;
  onUpgrade(): void;
}

const MODES: Array<{ value: RouteGuardTravelMode; label: string; icon: React.ReactNode }> = [
  { value: 'walking', label: 'Walking', icon: <Footprints size={18} color={membershipColors.navy} /> },
  { value: 'driving', label: 'Driving', icon: <Car size={18} color={membershipColors.navy} /> },
  { value: 'transit', label: 'Transit', icon: <Bus size={18} color={membershipColors.navy} /> },
];

const RISK_COLORS: Record<RouteGuardRiskLevel, { strong: string; soft: string; label: string }> = {
  low: { strong: '#059669', soft: '#ecfdf5', label: 'LOW' },
  amber: { strong: '#d97706', soft: '#fffbeb', label: 'AMBER' },
  red: { strong: '#e11d48', soft: '#fff1f2', label: 'RED' },
  unknown: { strong: '#64748b', soft: '#f1f5f9', label: 'UNKNOWN' },
};

export default function RouteGuard({
  premium,
  routeScansUsed,
  usageReady,
  onUsageChange,
  onBack,
  onUpgrade,
}: RouteGuardProps) {
  const [start, setStart] = useState('');
  const [startCoordinates, setStartCoordinates] = useState<RouteGuardScanInput['startCoordinates'] | null>(null);
  const [destination, setDestination] = useState('');
  const [travelMode, setTravelMode] = useState<RouteGuardTravelMode>('walking');
  const [result, setResult] = useState<RouteGuardScan | null>(null);
  const [loading, setLoading] = useState(false);
  const [locating, setLocating] = useState(false);
  const [tracking, setTracking] = useState(false);
  const [journeyLocation, setJourneyLocation] = useState<MapCoordinate | null>(null);
  const [journeyAccuracy, setJourneyAccuracy] = useState<number | null>(null);
  const [journeyTimestamp, setJourneyTimestamp] = useState<number | null>(null);
  const [trackingError, setTrackingError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [routeStatus, setRouteStatus] = useState<RouteGuardStatus | null>(null);
  const [routeStatusError, setRouteStatusError] = useState<string | null>(null);
  const [routeStatusLoading, setRouteStatusLoading] = useState(true);
  const stopLocationWatch = useRef<(() => void) | null>(null);
  const [backgroundState, setBackgroundState] = useState<RouteBackgroundState | null>(null);
  const [backgroundBusy, setBackgroundBusy] = useState(false);
  const pendingBackgroundStart = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let routeVersion = '';
    const read = async () => {
      try {
        const snapshot = await readBackgroundRoute();
        if (!active) return;
        if (snapshot?.enabled && snapshot.expiresAt <= Date.now()) {
          await stopBackgroundRoute();
          if (active) setBackgroundState(null);
        } else {
          setBackgroundState(snapshot);
          if (snapshot?.enabled) {
            const version = `${snapshot.sessionId}:${snapshot.lastRefreshAt}`;
            if (version !== routeVersion) { setResult(snapshot.route); routeVersion = version; }
            if (snapshot.lastLocation) {
              setJourneyLocation(snapshot.lastLocation);
              setJourneyAccuracy(snapshot.lastLocation.accuracyMetres);
              setJourneyTimestamp(snapshot.lastLocation.timestamp);
            }
          }
        }
      } catch { if (active) setTrackingError('Could not read background route status.'); }
      finally { if (active) timer = setTimeout(() => { void read(); }, 3000); }
    };
    void read();
    return () => {
      active = false;
      clearTimeout(timer);
      if (pendingBackgroundStart.current) void stopBackgroundRoute().catch(() => undefined);
    };
  }, []);

  const hasStart = start.trim().length > 0 || !!startCoordinates;
  const localDevelopment = Platform.OS === 'web' && routeStatus?.access?.localDevelopment === true;
  const accessState = routeGuardAccessState({ premium, localDevelopment, usageReady, routeScansUsed });
  const canScan = accessState.canAccess && accessState.allowanceReady && accessState.hasAllowance && hasStart && destination.trim().length > 0 && !loading && !locating && !backgroundBusy;

  const handleStartChange = (value: string) => {
    setStart(value);
    setStartCoordinates(null);
    setJourneyLocation(null);
    setTrackingError(null);
  };

  const useCurrentLocation = async () => {
    setLocating(true);
    setError(null);
    try {
      const position = await readJourneyLocation();
      setStart('Current location');
      setStartCoordinates({
        latitude: position.latitude,
        longitude: position.longitude,
        accuracyMetres: position.accuracyMetres ?? undefined,
      });
      setJourneyLocation({
        latitude: position.latitude,
        longitude: position.longitude,
      });
      setJourneyAccuracy(position.accuracyMetres);
      setJourneyTimestamp(position.timestamp);
    } catch (locationError) {
      setError(locationError instanceof Error ? locationError.message : 'RiskRadar could not access your current location.');
    } finally {
      setLocating(false);
    }
  };

  const clearLocationWatcher = () => {
    stopLocationWatch.current?.();
    stopLocationWatch.current = null;
  };

  const startJourneyTracking = async () => {
    try { await stopBackgroundRoute(); setBackgroundState(null); }
    catch { setTrackingError('Could not stop background monitoring. Try stopping it again.'); return; }
    if (!mounted.current) return;
    clearLocationWatcher();
    setJourneyTimestamp(null);
    setTracking(true);
    setTrackingError(null);
    stopLocationWatch.current = watchJourneyLocation(
      (position) => {
        setJourneyLocation({
          latitude: position.latitude,
          longitude: position.longitude,
        });
        setJourneyAccuracy(position.accuracyMetres);
        setJourneyTimestamp(position.timestamp);
        setTrackingError(null);
      },
      (locationError) => {
        setTracking(false);
        setTrackingError(locationError.message);
        clearLocationWatcher();
      },
      (warning) => {
        setJourneyTimestamp(null);
        setTrackingError(warning.message);
      },
    );
  };

  const stopJourneyTracking = async () => {
    clearLocationWatcher();
    setTracking(false);
    await stopBackgroundRoute();
    setBackgroundState(null);
  };

  const startBackground = async () => {
    if (!result || !premium) return;
    setBackgroundBusy(true);
    pendingBackgroundStart.current = true;
    setTrackingError(null);
    try {
      await stopJourneyTracking();
      if (!mounted.current) return;
      const snapshot = await startBackgroundRoute(result);
      setBackgroundState(snapshot);
    } catch (problem) {
      setTrackingError(problem instanceof Error ? problem.message : 'Background monitoring could not start.');
    } finally { pendingBackgroundStart.current = false; setBackgroundBusy(false); }
  };

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; clearLocationWatcher(); };
  }, []);

  useEffect(() => {
    let active = true;

    const loadRouteStatus = async () => {
      setRouteStatusLoading(true);
      try {
        const status = await getRouteGuardStatus();
        if (!active) return;
        setRouteStatus(status);
        setRouteStatusError(null);
      } catch (statusError) {
        if (!active) return;
        setRouteStatus(null);
        setRouteStatusError(statusError instanceof Error ? statusError.message : 'Route Guard readiness could not be checked.');
      } finally {
        if (active) setRouteStatusLoading(false);
      }
    };

    void loadRouteStatus();

    return () => {
      active = false;
    };
  }, []);

  const handleScan = async () => {
    if (!accessState.canAccess) {
      onUpgrade();
      return;
    }
    if (!canScan) return;

    try {
      setLoading(true);
      await stopJourneyTracking();
      setJourneyTimestamp(null);
      setError(null);
      const scan = await scanRouteGuard({
        start: startCoordinates ? 'Current location' : start.trim(),
        startCoordinates: startCoordinates ?? undefined,
        destination: destination.trim(),
        travelMode,
        entitlement: 'pro',
        routeScansUsed: localDevelopment ? 0 : routeScansUsed,
      });
      setResult(scan);
      if (startCoordinates) {
        setJourneyLocation({
          latitude: startCoordinates.latitude,
          longitude: startCoordinates.longitude,
        });
        setJourneyAccuracy(startCoordinates.accuracyMetres ?? null);
      }
      if (shouldRecordRouteUsage(scan.access)) await onUsageChange(scan.usage.usedAfter);
    } catch (scanError) {
      setError(scanError instanceof Error ? scanError.message : 'Route Guard could not scan this route.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <View style={membershipStyles.screen}>
      <ScrollView contentContainerStyle={membershipStyles.scrollContent} contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled">
        <View style={membershipStyles.content}>
          <Pressable onPress={onBack} accessibilityRole="button" style={({ pressed }) => [tw`self-start flex-row items-center px-4 py-3 rounded-full bg-slate-100 mb-7`, pressed && tw`opacity-70`]}>
            <ArrowLeft size={17} color={membershipColors.slate} />
            <Text style={tw`text-sm font-black text-slate-700 ml-2`}>Back</Text>
          </Pressable>

          <View style={tw`flex-row items-center mb-4`}>
            <View style={tw`w-12 h-12 rounded-2xl bg-indigo-50 border border-indigo-100 items-center justify-center mr-3`}>
              <Navigation size={23} color={membershipColors.indigo} />
            </View>
            <View style={tw`flex-1`}>
              <View style={tw`flex-row items-center`}>
                <Text style={tw`text-lg font-black text-slate-950`}>Route Guard</Text>
                <View style={tw`ml-2 rounded-full bg-indigo-600 px-2 py-1`}><Text style={tw`text-[9px] font-black tracking-widest text-white`}>{localDevelopment ? 'LOCAL DEV' : 'PRO'}</Text></View>
              </View>
              <Text style={tw`text-[10px] font-black tracking-widest text-indigo-600 mt-1`}>LIVE ROUTE INTELLIGENCE</Text>
            </View>
          </View>

          <Text style={tw`text-3xl font-black tracking-tight text-slate-950 leading-9 mb-3`}>Scan the journey, not just the destination.</Text>
          <Text style={tw`text-sm text-slate-500 leading-6 mb-7`}>Enter a start and destination to scan route sections against RiskRadar area intelligence. Google routing is not used in this version.</Text>

          <RouteGuardStatusCard
            status={routeStatus}
            loading={routeStatusLoading}
            error={routeStatusError}
            scansRemaining={Math.max(0, 100 - routeScansUsed)}
          />

          {localDevelopment ? (
            <View style={[membershipStyles.card, tw`bg-indigo-50 border-indigo-100 mb-5`]}>
              <Text style={tw`text-sm font-black text-indigo-900`}>Local development access</Text>
              <Text style={tw`text-xs text-indigo-800 leading-5 mt-2`}>Try real routes and foreground GPS on this computer without Supabase or payment. This does not create a PRO subscription. Public routing limits still apply.</Text>
            </View>
          ) : null}

          {!premium && backgroundState?.enabled ? (
            <Pressable accessibilityRole="button" onPress={() => { void stopJourneyTracking().catch(() => setTrackingError('Could not stop background monitoring. Please retry.')); }} style={tw`bg-slate-900 rounded-xl px-4 py-3 mb-4`}>
              <Text style={tw`text-white font-bold text-center`}>Stop active background route</Text>
            </Pressable>
          ) : null}
          {!accessState.canAccess && !routeStatusLoading ? (
            <View style={[membershipStyles.card, membershipStyles.elevatedCard, tw`border-indigo-100 mb-5`]}>
              <View style={tw`w-12 h-12 rounded-2xl bg-indigo-50 items-center justify-center mb-4`}><LockKeyhole size={23} color={membershipColors.indigo} /></View>
              <Text style={tw`text-xl font-black text-slate-950 mb-2`}>Route Guard is a PRO feature</Text>
              <Text style={tw`text-sm text-slate-500 leading-6 mb-5`}>PRO includes 100 route scans each calendar month, with walking, driving, and transit planning previews.</Text>
              <Pressable onPress={onUpgrade} accessibilityRole="button" style={({ pressed }) => [membershipStyles.primaryButton, pressed && tw`opacity-80`]}>
                <Sparkles size={18} color="white" />
                <Text style={tw`text-white font-black ml-2`}>Explore RiskRadar PRO</Text>
              </Pressable>
            </View>
          ) : accessState.canAccess ? (
            <>
              <View style={[membershipStyles.card, tw`bg-slate-50 mb-5`]}>
                <LocationInput label="START" value={start} onChangeText={handleStartChange} placeholder="Postcode or place" />
                <Pressable
                  onPress={() => void useCurrentLocation()}
                  disabled={locating || loading}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    tw`mb-4 rounded-2xl border border-indigo-100 bg-white px-4 py-3 flex-row items-center justify-center`,
                    pressed && tw`opacity-75`,
                    (locating || loading) && tw`opacity-60`,
                  ]}
                >
                  {locating ? <ActivityIndicator color={membershipColors.indigo} /> : <Crosshair size={17} color={membershipColors.indigo} />}
                  <Text style={tw`text-xs font-black text-indigo-700 ml-2`}>
                    {locating ? 'Finding current location...' : startCoordinates ? 'Current location selected' : 'Use current location'}
                  </Text>
                </Pressable>
                <LocationInput label="DESTINATION" value={destination} onChangeText={setDestination} placeholder="Where are you going?" />

                <Text style={tw`text-[10px] font-black tracking-widest text-slate-400 mb-3`}>TRAVEL MODE</Text>
                <View style={tw`flex-row gap-2 mb-5`}>
                  {MODES.map((mode) => {
                    const selected = travelMode === mode.value;
                    return (
                      <Pressable key={mode.value} onPress={() => setTravelMode(mode.value)} accessibilityRole="button" accessibilityState={{ selected }} style={({ pressed }) => [tw`flex-1 rounded-2xl border px-2 py-3 items-center`, selected ? tw`border-indigo-300 bg-indigo-50` : tw`border-slate-200 bg-white`, pressed && tw`opacity-75`]}>
                        {mode.icon}
                        <Text style={[tw`text-[11px] font-black mt-2`, selected ? tw`text-indigo-700` : tw`text-slate-600`]}>{mode.label}</Text>
                      </Pressable>
                    );
                  })}
                </View>

                {error ? <Text selectable style={tw`text-sm font-bold text-rose-600 mb-4`}>{error}</Text> : null}
                <Pressable onPress={() => void handleScan()} disabled={!canScan} accessibilityRole="button" accessibilityState={{ disabled: !canScan }} style={({ pressed }) => [membershipStyles.primaryButton, (!canScan || loading) && tw`opacity-50`, pressed && canScan && tw`opacity-80`]}>
                  {loading ? <ActivityIndicator color="white" /> : <ShieldAlert size={19} color="white" />}
                  <Text style={tw`text-white font-black ml-2`}>{loading ? 'Building route preview...' : accessState.allowanceReady ? 'Scan route' : 'Loading allowance...'}</Text>
                </Pressable>
                <Text style={tw`text-[11px] text-slate-400 text-center mt-3`}>{localDevelopment ? 'Development scans do not use a paid monthly allowance.' : `${Math.max(0, 100 - routeScansUsed)} of 100 scans remaining this month`}</Text>
              </View>

              {result ? (
                <RouteResult
                  result={result}
                  currentLocation={journeyLocation}
                  currentAccuracy={journeyAccuracy}
                  currentTimestamp={journeyTimestamp}
                  tracking={tracking}
                  backgroundTracking={!!backgroundState?.enabled}
                  trackingError={trackingError}
                  onStartTracking={startJourneyTracking}
                  onStopTracking={() => { void stopJourneyTracking().catch(() => setTrackingError('Could not stop background monitoring. Please retry.')); }}
                />
              ) : null}
              {Platform.OS !== 'web' && result ? (
                <View style={[membershipStyles.card, tw`mb-5`]}>
                  <Text style={tw`text-sm font-black text-slate-950`}>Background route monitoring</Text>
                  <Text style={tw`text-xs text-slate-500 leading-5 mt-2`}>
                    {backgroundState?.enabled
                      ? `Active until ${new Date(backgroundState.expiresAt).toLocaleTimeString()}. Location updates depend on your device and permissions.`
                      : 'Monitor this route while the app is in the background, for up to four hours. Requires background location and an installed or development build.'}
                  </Text>
                  {backgroundState?.warning ? <Text style={tw`text-xs text-amber-700 mt-2`}>{backgroundState.warning}</Text> : null}
                  {backgroundState?.lastAlert ? <Text style={tw`text-xs font-bold text-slate-700 mt-2`}>Latest: {backgroundState.lastAlert.title}. {backgroundState.lastAlert.body}</Text> : null}
                  {backgroundState?.lastAlert ? <RouteAlertEvidence alert={backgroundState.lastAlert} /> : null}
                  <Pressable accessibilityRole="button" disabled={backgroundBusy} onPress={() => {
                    if (backgroundState?.enabled) void stopJourneyTracking().catch(() => setTrackingError('Could not stop background monitoring. Please retry.'));
                    else void startBackground();
                  }} style={tw`bg-indigo-600 rounded-xl px-4 py-3 mt-3`}>
                    <Text style={tw`text-white text-center font-bold`}>{backgroundBusy ? 'Starting background monitoring...' : backgroundState?.enabled ? 'Stop background route' : 'Start background route'}</Text>
                  </Pressable>
                </View>
              ) : null}
            </>
          ) : null}

          <View style={tw`rounded-3xl border border-amber-100 bg-amber-50 px-5 py-4`}>
            <Text style={tw`text-xs font-black text-amber-800 mb-1`}>Area intelligence, not guaranteed safety</Text>
            <Text style={tw`text-xs text-amber-700 leading-5`}>Route Guard is area intelligence, not emergency guidance. Free public routing can be unavailable or approximate, and transit mode currently uses a walking-corridor estimate.</Text>
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

function RouteGuardStatusCard({
  status,
  loading,
  error,
  scansRemaining,
}: {
  status: RouteGuardStatus | null;
  loading: boolean;
  error: string | null;
  scansRemaining: number;
}) {
  const providerLabel = status?.provider === 'free-osm'
    ? 'Free UK routing configured'
    : status?.provider === 'mock'
      ? 'Mock routing ready'
      : status?.provider === 'unavailable'
        ? 'Routing status unavailable'
        : 'Checking route engine';
  const providerColor = status?.ready ? membershipColors.indigo : '#d97706';

  return (
    <View style={[membershipStyles.card, tw`bg-white border-indigo-100 mb-5`]}>
      <View style={tw`flex-row items-start justify-between`}>
        <View style={tw`flex-1 pr-3`}>
          <Text style={tw`text-[10px] font-black tracking-widest text-slate-400 mb-1`}>ROUTE GUARD STATUS</Text>
          <Text style={{ color: providerColor, fontSize: 15, fontWeight: '900' }}>
            {loading ? 'Checking route engine...' : providerLabel}
          </Text>
          <Text style={tw`text-xs text-slate-500 leading-5 mt-2`}>
            {error
              ? 'Status check failed, but you can still try a route scan while the local API is running.'
              : status?.google.required
                ? 'Google routing is configured for later paid routing.'
                : 'No Google billing or frontend map key is required for this preview.'}
          </Text>
        </View>
        <View style={tw`rounded-2xl bg-indigo-50 px-3 py-2 items-center min-w-16`}>
          {loading ? (
            <ActivityIndicator color={membershipColors.indigo} />
          ) : (
            <>
              <Text style={tw`text-lg font-black text-indigo-600`}>{status?.access?.localDevelopment ? 'DEV' : scansRemaining}</Text>
              <Text style={tw`text-[8px] font-black tracking-widest text-indigo-500`}>{status?.access?.localDevelopment ? 'LOCAL' : 'LEFT'}</Text>
            </>
          )}
        </View>
      </View>
      {error ? <Text selectable style={tw`text-[11px] font-bold text-amber-700 mt-3`}>{error}</Text> : null}
      {status ? (
        <View style={tw`flex-row flex-wrap gap-2 mt-4`}>
          <StatusPill label={status.access?.localDevelopment ? 'Local testing access' : `${status.usage.includedMonthlyScans} scans/month`} />
          <StatusPill label={`Provider: ${status.provider}`} />
          <StatusPill label={status.supabase.requiredForRouteScan ? 'Supabase required' : 'Works without Supabase'} />
        </View>
      ) : null}
    </View>
  );
}

function StatusPill({ label }: { label: string }) {
  return (
    <View style={tw`rounded-full border border-slate-200 bg-slate-50 px-3 py-2`}>
      <Text style={tw`text-[10px] font-black text-slate-600`}>{label}</Text>
    </View>
  );
}

function LocationInput({ label, value, onChangeText, placeholder }: { label: string; value: string; onChangeText(value: string): void; placeholder: string }) {
  return (
    <View style={tw`mb-4`}>
      <Text style={tw`text-[10px] font-black tracking-widest text-slate-400 mb-2`}>{label}</Text>
      <View style={tw`h-15 rounded-2xl border border-slate-200 bg-white px-4 flex-row items-center`}>
        <MapPin size={19} color="#94a3b8" />
        <TextInput value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor="#94a3b8" autoCorrect={false} style={tw`flex-1 h-full ml-3 text-sm font-bold text-slate-900`} />
      </View>
    </View>
  );
}

function RouteResult({
  result: scannedResult,
  currentLocation,
  currentAccuracy,
  currentTimestamp,
  tracking: foregroundTracking,
  backgroundTracking,
  trackingError,
  onStartTracking,
  onStopTracking,
}: {
  result: RouteGuardScan;
  currentLocation: MapCoordinate | null;
  currentAccuracy: number | null;
  currentTimestamp: number | null;
  tracking: boolean;
  backgroundTracking: boolean;
  trackingError: string | null;
  onStartTracking(): void;
  onStopTracking(): void;
}) {
  const tracking = foregroundTracking || backgroundTracking;
  const [liveResult, setLiveResult] = useState<RouteGuardScan | null>(null);
  const [liveIncidentMarkers, setLiveIncidentMarkers] = useState<LiveIncidentMapMarker[]>(
    () => scannedResult.liveIncidentMarkers ?? [],
  );
  const [liveUpdatedAt, setLiveUpdatedAt] = useState<string | null>(null);
  const [liveRefreshError, setLiveRefreshError] = useState<string | null>(null);
  const [followPosition, setFollowPosition] = useState(true);
  const result = liveResult ?? scannedResult;

  useEffect(() => {
    if (tracking) setFollowPosition(true);
  }, [tracking]);

  useEffect(() => {
    setLiveResult(null);
    setLiveIncidentMarkers(scannedResult.liveIncidentMarkers ?? []);
    setLiveUpdatedAt(null);
    setLiveRefreshError(null);
  }, [scannedResult]);

  useEffect(() => {
    if (!tracking || backgroundTracking || scannedResult.provider !== 'free-osm') return;
    return startRouteRiskPolling({
      request: (signal) => refreshRouteGuardRisk(scannedResult, signal),
      onValue: (response) => {
        const updated = applyRouteLiveRefresh(scannedResult.sampledRiskScores, response);
        setLiveResult({ ...scannedResult, ...updated });
        setLiveIncidentMarkers(updated.liveIncidentMarkers);
        setLiveUpdatedAt(response.live.calculatedAt);
        setLiveRefreshError(null);
      },
      onError: () => setLiveRefreshError('Live refresh unavailable. Showing the last route reading; new approach alerts are paused until the connection recovers.'),
    });
  }, [scannedResult, tracking, backgroundTracking]);

  const risk = RISK_COLORS[result.overallRiskLevel];
  const routePoints = result.routePoints.map(({ latitude, longitude }) => ({ latitude, longitude }));
  const routeRiskSamples = result.sampledRiskScores
    .filter((sample): sample is RouteMapRiskSample => Number.isFinite(sample.latitude) && Number.isFinite(sample.longitude))
    .map((sample) => ({
      pointIndex: sample.pointIndex,
      latitude: sample.latitude,
      longitude: sample.longitude,
      score: sample.score,
      riskLevel: sample.riskLevel,
      basis: sample.basis,
      contextLabel: sample.contextLabel,
    }));
  const mapCenter = centerForRoute(routePoints);
  const progress = currentLocation ? summarizeRouteProgress({
    currentLocation,
    routePoints,
    routeRiskSamples,
    alertRadiusMetres: 500,
  }) : null;
  const liveRiskLevel = progress?.upcomingHotzone?.riskLevel ?? progress?.nearestSample?.riskLevel ?? result.overallRiskLevel;
  const liveRisk = RISK_COLORS[tracking && trackingError ? 'unknown' : liveRiskLevel];

  return (
    <View style={[membershipStyles.card, membershipStyles.elevatedCard, tw`mb-5`]}>
      <View style={tw`flex-row items-start justify-between mb-5`}>
        <View style={tw`flex-1 pr-3`}>
          <Text style={tw`text-[10px] font-black tracking-widest text-slate-400 mb-1`}>ROUTE PREVIEW RESULT</Text>
          <Text style={tw`text-lg font-black text-slate-950`}>{result.start} to {result.destination}</Text>
          <View style={tw`flex-row items-center mt-2`}><Clock3 size={15} color={membershipColors.slate} /><Text style={tw`text-xs font-bold text-slate-500 ml-2`}>{result.distanceEstimate.kilometres} km - about {result.durationEstimate.minutes} min</Text></View>
          {result.geocoded ? (
            <Text style={tw`text-[11px] text-slate-400 leading-4 mt-2`}>
              {result.geocoded.start.label} to {result.geocoded.destination.label}
            </Text>
          ) : null}
        </View>
        <View style={{ borderRadius: 18, backgroundColor: risk.soft, paddingHorizontal: 13, paddingVertical: 10, alignItems: 'center' }}>
          <Text style={{ color: risk.strong, fontSize: 22, fontWeight: '900' }}>{result.overallRiskScore ?? '-'}</Text>
          <Text style={{ color: risk.strong, fontSize: 9, fontWeight: '900', letterSpacing: 1 }}>{risk.label}</Text>
        </View>
      </View>

      {result.overallRiskLevel === 'unknown' ? (
        <Text accessibilityRole="alert" style={tw`text-sm text-slate-600 leading-5 mb-4`}>
          Risk data is unavailable for {result.sampledRiskScores.filter((sample) => sample.riskLevel === 'unknown').length} of {result.sampledRiskScores.length} route sections. The real route is shown, but no overall score is assigned. Missing data does not mean low risk.
        </Text>
      ) : null}

      {routePoints.length >= 2 ? (
        <View style={tw`overflow-hidden rounded-3xl border border-slate-200 bg-slate-50 mb-5`}>
          <CrimeMapCanvas
            center={mapCenter}
            markers={[]}
            liveIncidentMarkers={liveIncidentMarkers}
            selectedPoint={currentLocation ?? routePoints[0]}
            selectedPointLabel={currentLocation ? trackingError ? 'Last known location' : 'Your current location' : 'Route start'}
            followPoint={tracking && !trackingError && followPosition ? currentLocation : null}
            onFollowInterrupted={() => setFollowPosition(false)}
            areaPoints={[]}
            boundaryPoints={[]}
            routeLine={{ points: routePoints, riskLevel: result.overallRiskLevel }}
            routeRiskSamples={routeRiskSamples}
            dataKey={`${result.provider}:${result.start}:${result.destination}`}
            onMapPress={() => undefined}
            onOpenEvidence={() => undefined}
          />
          {tracking ? (
            <Pressable onPress={() => setFollowPosition((value) => !value)} accessibilityRole="button" style={tw`bg-white px-4 py-3 flex-row items-center justify-center`}>
              <Crosshair size={17} color={membershipColors.indigo} />
              <Text style={tw`text-xs font-black text-indigo-700 ml-2`}>{followPosition ? 'Explore map' : 'Follow my position'}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {result.provider === 'free-osm' ? <RouteLiveCoverage value={result.liveData} /> : null}

      <LiveProgressCard
        progress={progress}
        currentAccuracy={currentAccuracy}
        tracking={tracking}
        trackingError={trackingError}
        color={liveRisk}
        onStartTracking={onStartTracking}
        onStopTracking={onStopTracking}
      />

      <RouteJourneyAlerts
        result={scannedResult}
        liveResult={result}
        currentLocation={currentLocation}
        progress={progress}
        tracking={foregroundTracking && !liveRefreshError && !trackingError}
        accuracyMetres={currentAccuracy}
        locationTimestamp={currentTimestamp}
      />

      <View style={tw`rounded-2xl bg-slate-50 px-4 py-3 mb-5`}>
        <Text style={tw`text-xs font-black text-slate-700`}>
          {result.provider === 'mock' ? 'Live refresh unavailable for generated routes'
            : liveRefreshError ? 'Route data refresh retrying'
              : tracking ? 'Route data refresh running' : 'Route data refresh paused'}
        </Text>
        <Text style={tw`text-xs text-slate-500 mt-1`}>
          {liveUpdatedAt ? `Last checked: ${new Date(liveUpdatedAt).toLocaleTimeString()}. ` : ''}
          {result.provider === 'mock' ? 'Scan a real route to receive live incident updates.'
            : tracking ? 'Checks again one minute after each update. Public source coverage and reporting delays apply.' : 'Start live position to refresh route risks.'}
        </Text>
        {liveRefreshError ? <Text style={tw`text-xs text-amber-700 mt-2`}>{liveRefreshError}</Text> : null}
      </View>

      <View style={tw`rounded-2xl border border-slate-100 bg-slate-50 px-4 py-3 mb-5`}>
        <Text style={tw`text-[10px] font-black tracking-widest text-slate-400 mb-1`}>ROUTE SOURCE</Text>
        <Text style={tw`text-xs font-bold text-slate-700`}>
          {result.provider === 'free-osm' ? 'Free OSM/OSRM route scan' : 'Generated fallback route scan'}
        </Text>
        {result.routeProvider ? <Text style={tw`text-[11px] text-slate-500 leading-4 mt-1`}>{result.routeProvider.modeDisclosure}</Text> : null}
        {result.provider === 'free-osm' ? (
          <View style={tw`flex-row flex-wrap gap-3 mt-2`}>
            {[
              { label: 'OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' },
              { label: 'Routing: OSRM / FOSSGIS', url: 'https://routing.openstreetmap.de/about.html' },
              { label: 'Fix the map', url: 'https://www.openstreetmap.org/fixthemap' },
            ].map((link) => (
              <Pressable key={link.url} accessibilityRole="link" onPress={() => void Linking.openURL(link.url).catch(() => undefined)}>
                <Text style={tw`text-[11px] text-indigo-700 underline`}>{link.label}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        {result.fallbackReason ? <Text selectable style={tw`text-[11px] text-amber-700 leading-4 mt-1`}>Fallback used: {result.fallbackReason}</Text> : null}
      </View>

      <View style={tw`flex-row items-center mb-5`}>
        {result.sampledRiskScores.map((sample, index) => (
          <React.Fragment key={sample.pointIndex}>
            {index > 0 ? <View style={tw`flex-1 h-1 bg-slate-200`} /> : null}
            <View style={{ width: 15, height: 15, borderRadius: 8, backgroundColor: RISK_COLORS[sample.riskLevel].strong, borderWidth: 3, borderColor: RISK_COLORS[sample.riskLevel].soft }} />
          </React.Fragment>
        ))}
      </View>

      <Text style={tw`text-sm font-black text-slate-950 mb-3`}>Hotzone sections</Text>
      {result.hotzoneSections.length > 0 ? result.hotzoneSections.map((hotzone) => {
        const color = RISK_COLORS[hotzone.riskLevel];
        return (
          <View key={hotzone.id} style={[tw`rounded-2xl px-4 py-3 mb-2 flex-row items-center`, { backgroundColor: color.soft }]}>
            <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: color.strong, marginRight: 10 }} />
            <View style={tw`flex-1`}><Text style={tw`text-xs font-black text-slate-900`}>Route samples {hotzone.startPointIndex + 1}-{hotzone.endPointIndex + 1}</Text><Text style={tw`text-[11px] text-slate-500 mt-1`}>{hotzone.summary}</Text></View>
            <Text style={{ color: color.strong, fontSize: 16, fontWeight: '900' }}>{hotzone.riskScore}</Text>
          </View>
        );
      }) : <Text style={tw`text-xs text-slate-500 mb-3`}>{result.overallRiskLevel === 'unknown'
        ? 'Hotzone coverage is incomplete because some route data is unavailable.'
        : 'No elevated sections were found in the available route samples. This does not guarantee safety.'}</Text>}

      <Text style={tw`text-[10px] text-slate-400 leading-4 mt-3`}>{result.disclaimer}</Text>
      <Text style={tw`text-[10px] font-bold text-indigo-600 mt-2`}>Google requests made: 0</Text>
    </View>
  );
}

function RouteLiveCoverage({ value }: { value: RouteLiveData | undefined }) {
  const [now, setNow] = useState(Date.now);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const model = describeRouteLiveData(value, now);
  return (
    <View style={tw`rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 mb-5`}>
      <Text accessibilityRole="header" style={tw`text-xs font-black text-slate-800`}>{model.title}</Text>
      <Text style={tw`text-xs text-slate-600 leading-5 mt-1`}>{model.detail}</Text>
      {model.sources.length > 0 ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded((open) => !open)} style={tw`py-2 mt-1`}>
          <Text style={tw`text-xs font-bold text-indigo-700`}>{expanded ? 'Hide source details' : 'View source details'}</Text>
        </Pressable>
      ) : null}
      {expanded ? model.sources.map((source) => (
        <View key={source.id} style={tw`mt-3`}>
          <Text style={tw`text-xs font-bold text-slate-700`}>{source.label}: {source.stateLabel}</Text>
          <Text style={tw`text-[11px] text-slate-500 mt-1`}>{source.detail}</Text>
          <Text style={tw`text-[11px] text-slate-500 mt-1`}>
            {source.lastSuccessAt ? `Last successful check: ${new Date(source.lastSuccessAt).toLocaleString()}` : 'No successful source check recorded.'}
          </Text>
        </View>
      )) : null}
    </View>
  );
}

function RouteJourneyAlerts({ result, liveResult, currentLocation, progress, tracking, accuracyMetres, locationTimestamp }: {
  result: RouteGuardScan;
  liveResult: RouteGuardScan;
  currentLocation: MapCoordinate | null;
  progress: RouteGuardProgressSummary | null;
  tracking: boolean;
  accuracyMetres: number | null;
  locationTimestamp: number | null;
}) {
  const alertedKeys = useRef(new Set<string>());
  const [latest, setLatest] = useState<RouteApproachAlert | null>(null);
  const [notificationStatus, setNotificationStatus] = useState('On-screen alerts are ready. Keep Route Guard open while travelling.');

  useEffect(() => {
    alertedKeys.current.clear();
    setLatest(null);
  }, [result]);

  useEffect(() => {
    const alert = evaluateRouteApproachAlert({
      progress, tracking, provider: result.provider, accuracyMetres, locationTimestamp,
      now: Date.now(), alertedKeys: alertedKeys.current,
      incidentContext: currentLocation ? { currentLocation, routePoints: liveResult.routePoints,
        samples: liveResult.sampledRiskScores, impacts: liveResult.routeIncidentImpacts,
        liveData: liveResult.liveData } : undefined,
    });
    if (!alert) return;
    alertedKeys.current.add(alert.key);
    setLatest(alert);
    let active = true;
    void sendRouteApproachNotification(alert).then((delivered) => {
      if (active) setNotificationStatus(delivered
        ? 'Notification sent. Keep Route Guard open for further journey alerts.'
        : 'Alert shown here. Notifications are unavailable or not enabled; keep Route Guard visible.');
    });
    return () => { active = false; };
  }, [result, liveResult, currentLocation, progress, tracking, accuracyMetres, locationTimestamp]);

  const enableNotifications = async () => {
    const granted = await requestRouteNotificationPermission();
    setNotificationStatus(granted
      ? 'Notifications enabled for new route alerts. Keep Route Guard open while travelling.'
      : 'Notifications are not enabled. Journey alerts still appear here.');
  };

  return (
    <View style={tw`rounded-2xl border border-slate-200 px-4 py-4 mb-5`}>
      <Text style={tw`text-xs font-black text-slate-900`}>Journey alerts</Text>
      <Text style={tw`text-xs text-slate-500 leading-5 mt-2`}>{notificationStatus}</Text>
      {liveResult.routeIncidentCoverage?.mode === 'full-route' ? (
        <Text style={tw`text-[11px] font-bold mt-2 ${liveResult.routeIncidentCoverage.truncated ? 'text-amber-700' : 'text-emerald-700'}`}>
          {liveResult.routeIncidentCoverage.truncated
            ? `Live incident scan reached a processing or ${liveResult.routeIncidentCoverage.candidateLimit}-result limit; coverage may be incomplete.`
            : 'Full route incident scan active.'}
        </Text>
      ) : null}
      {tracking && (accuracyMetres === null || accuracyMetres > 100 || locationTimestamp === null) ? (
        <Text style={tw`text-xs text-amber-700 mt-2`}>Waiting for a precise GPS reading before sending approach alerts.</Text>
      ) : null}
      {result.provider === 'mock' ? (
        <Text style={tw`text-xs text-amber-700 mt-2`}>Approach alerts are unavailable for a generated route.</Text>
      ) : null}
      <Pressable onPress={enableNotifications} accessibilityRole="button" style={tw`self-start bg-indigo-50 rounded-xl px-4 py-3 mt-3`}>
        <Text style={tw`text-xs font-black text-indigo-700`}>{Platform.OS === 'web' ? 'Enable browser alerts' : 'Enable device alerts'}</Text>
      </Pressable>
      <View accessibilityLiveRegion="assertive" accessibilityRole="alert">
        {latest ? (
          <View style={[tw`rounded-xl px-3 py-3 mt-3`, { backgroundColor: RISK_COLORS[latest.level].soft }]}>
            <Text style={tw`text-[10px] font-bold text-slate-500 mb-1`}>LATEST JOURNEY ALERT</Text>
            <Text style={{ color: RISK_COLORS[latest.level].strong, fontWeight: '900' }}>{latest.title}</Text>
            <Text style={tw`text-xs text-slate-700 leading-5 mt-1`}>{latest.body}</Text>
            <RouteAlertEvidence alert={latest} />
          </View>
        ) : null}
      </View>
    </View>
  );
}

function RouteAlertEvidence({ alert }: { alert: RouteApproachAlert }) {
  return (
    <View>
      {alert.observedAt ? <Text style={tw`text-[11px] text-slate-500 mt-2`}>Source last checked: {new Date(alert.observedAt).toLocaleString()}</Text> : null}
      {alert.sourceUrl ? (
        <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(alert.sourceUrl!).catch(() => undefined)} style={tw`self-start py-2 mt-1`}>
          <Text style={tw`text-xs font-bold text-indigo-700 underline`}>View source report</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function LiveProgressCard({
  progress,
  currentAccuracy,
  tracking,
  trackingError,
  color,
  onStartTracking,
  onStopTracking,
}: {
  progress: RouteGuardProgressSummary | null;
  currentAccuracy: number | null;
  tracking: boolean;
  trackingError: string | null;
  color: { strong: string; soft: string; label: string };
  onStartTracking(): void;
  onStopTracking(): void;
}) {
  const waitingForLocation = tracking && !!trackingError;
  const statusCopy = waitingForLocation ? 'WAITING FOR LOCATION' : progress?.status === 'off-route'
    ? 'OFF SCANNED ROUTE'
    : tracking
      ? 'LIVE POSITION ACTIVE'
      : 'LIVE POSITION READY';
  const alert = formatRouteGuardAlert(progress, waitingForLocation ? trackingError! : undefined);

  return (
    <View style={[tw`rounded-3xl border px-4 py-4 mb-5`, { backgroundColor: color.soft, borderColor: `${color.strong}33` }]}>
      <View style={tw`flex-row items-start justify-between`}>
        <View style={tw`flex-1 pr-3`}>
          <Text style={{ color: color.strong, fontSize: 10, fontWeight: '900', letterSpacing: 1.2 }}>{statusCopy}</Text>
          <Text style={tw`text-sm font-black text-slate-950 mt-1`}>{alert.title}</Text>
          <Text style={tw`text-xs text-slate-600 leading-5 mt-2`}>
            {alert.detail}
          </Text>
          <Text style={{ color: color.strong, fontSize: 11, fontWeight: '900', marginTop: 8 }}>{alert.action}</Text>
          {currentAccuracy ? (
            <Text style={tw`text-[10px] text-slate-400 mt-2`}>Location accuracy: about {Math.round(currentAccuracy)} m</Text>
          ) : null}
        </View>
        {alert.scoreLabel ? (
          <View style={{ minWidth: 58, borderRadius: 18, backgroundColor: 'white', paddingHorizontal: 10, paddingVertical: 9, alignItems: 'center' }}>
            <Text style={{ color: color.strong, fontSize: 16, fontWeight: '900' }}>{alert.scoreLabel.split(' ')[0]}</Text>
            <Text style={{ color: color.strong, fontSize: 8, fontWeight: '900', letterSpacing: 1 }}>{alert.scoreLabel.split(' ').slice(1).join(' ')}</Text>
            {alert.distanceLabel ? <Text style={tw`text-[8px] font-black text-slate-400 mt-1`}>{alert.distanceLabel}</Text> : null}
          </View>
        ) : null}
      </View>

      {trackingError && !waitingForLocation ? <Text selectable style={tw`text-xs font-bold text-rose-600 mt-3`}>{trackingError}</Text> : null}

      <Pressable
        onPress={tracking ? onStopTracking : onStartTracking}
        accessibilityRole="button"
        style={({ pressed }) => [
          tw`mt-4 rounded-2xl px-4 py-3 flex-row items-center justify-center`,
          { backgroundColor: tracking ? '#0f172a' : color.strong },
          pressed && tw`opacity-80`,
        ]}
      >
        <Crosshair size={17} color="white" />
        <Text style={tw`text-white font-black ml-2`}>
          {tracking ? 'Stop live position' : 'Start live position'}
        </Text>
      </Pressable>
    </View>
  );
}

function centerForRoute(points: MapCoordinate[]): MapCoordinate {
  if (!points.length) return { latitude: 52.6, longitude: -1.5 };
  return points.reduce(
    (current, point) => ({
      latitude: current.latitude + point.latitude / points.length,
      longitude: current.longitude + point.longitude / points.length,
    }),
    { latitude: 0, longitude: 0 },
  );
}
