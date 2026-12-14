import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  APIProvider,
  APILoadingStatus,
  useApiIsLoaded,
  useApiLoadingStatus,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';

const MAPS_LIBRARIES: string[] = ['marker', 'places', 'geometry', 'routes'];

export const GMP_ATTRIBUTION_IDS: string[] = ['gmp_mcp_codeassist_v1_aistudio'];

export interface MapsStatusContextValue {
  isLoaded: boolean;
  loadError: Error | undefined;
  authError: string | null;
}

const MapsStatusContext = createContext<MapsStatusContextValue>({
  isLoaded: false,
  loadError: undefined,
  authError: null,
});

export function useMapsStatus(): MapsStatusContextValue {
  return useContext(MapsStatusContext);
}

const MapsStatusReader: React.FC<{
  providerError: Error | undefined;
  children: React.ReactNode;
}> = ({ providerError, children }) => {
  const apiIsLoaded = useApiIsLoaded();
  const loadingStatus = useApiLoadingStatus();

  const value = useMemo<MapsStatusContextValue>(() => {
    const isAuthError = loadingStatus === APILoadingStatus.AUTH_FAILURE;
    const isFailed = loadingStatus === APILoadingStatus.FAILED;
    const isReady = Boolean(
      apiIsLoaded &&
        loadingStatus === APILoadingStatus.LOADED &&
        typeof window !== 'undefined' &&
        window.google?.maps?.Map
    );

    return {
      isLoaded: isReady,
      loadError:
        providerError ||
        (isFailed ? new Error('Failed to load Google Maps JavaScript API.') : undefined),
      authError: isAuthError
        ? 'Google Maps API key authentication failed. Check your API key restrictions or billing status.'
        : null,
    };
  }, [apiIsLoaded, loadingStatus, providerError]);

  return (
    <MapsStatusContext.Provider value={value}>
      {children}
    </MapsStatusContext.Provider>
  );
};

export const MapsProvider: React.FC<{
  apiKey: string;
  children: React.ReactNode;
}> = ({ apiKey, children }) => {
  const [providerError, setProviderError] = useState<Error | undefined>(undefined);

  useEffect(() => {
    setProviderError(undefined);
  }, [apiKey]);

  const emptyStatus = useMemo<MapsStatusContextValue>(
    () => ({ isLoaded: false, loadError: undefined, authError: null }),
    []
  );

  if (!apiKey) {
    return (
      <MapsStatusContext.Provider value={emptyStatus}>
        {children}
      </MapsStatusContext.Provider>
    );
  }

  return (
    <APIProvider
      apiKey={apiKey}
      libraries={MAPS_LIBRARIES}
      language="en"
      region="US"
      onError={(err) => {
        setProviderError(
          err instanceof Error ? err : new Error(String(err || 'Google Maps load error'))
        );
      }}
    >
      <MapsStatusReader providerError={providerError}>{children}</MapsStatusReader>
    </APIProvider>
  );
};

export const MapTrafficLayer: React.FC<{ mapId?: string }> = ({ mapId }) => {
  const map = useMap(mapId);
  const mapsLib = useMapsLibrary('maps');
  const trafficLayerRef = useRef<google.maps.TrafficLayer | null>(null);

  useEffect(() => {
    if (!map || !mapsLib) return;

    const layer = new mapsLib.TrafficLayer();
    layer.setMap(map);
    trafficLayerRef.current = layer;

    return () => {
      layer.setMap(null);
      if (trafficLayerRef.current === layer) {
        trafficLayerRef.current = null;
      }
    };
  }, [map, mapsLib]);

  return null;
};

export const MapInstanceBridge: React.FC<{
  mapId?: string;
  onMapChange: (map: google.maps.Map | null) => void;
}> = ({ mapId, onMapChange }) => {
  const map = useMap(mapId);
  const onMapChangeRef = useRef(onMapChange);
  onMapChangeRef.current = onMapChange;

  useEffect(() => {
    onMapChangeRef.current(map);
    return () => {
      onMapChangeRef.current(null);
    };
  }, [map]);

  return null;
};
