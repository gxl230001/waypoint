import React, { useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import * as Location from "expo-location";
import MapView, { Marker, Polyline } from "react-native-maps";
import { positionOnRoute, routePath, type Coordinate } from "./geo";
import type { Route } from "./types";

type RouteMapProps = {
  route: Route | null;
  /** Guidance progress along `route`, if it is being followed. */
  progress: { legIndex: number; stepsInLeg: number } | null;
};

/** Map of the phone's location with the estimated shape of a saved route. */
export function RouteMap({ route, progress }: RouteMapProps) {
  const [here, setHere] = useState<Coordinate | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const permission = await Location.requestForegroundPermissionsAsync();
        if (permission.status !== "granted") {
          if (active) setProblem("Allow location access to see the map.");
          return;
        }
        const position =
          (await Location.getLastKnownPositionAsync()) ??
          (await Location.getCurrentPositionAsync({}));
        if (active) setHere(position.coords);
      } catch {
        if (active) setProblem("Your location is not available right now.");
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const origin = route?.origin ?? here;
  const path = useMemo(
    () => (route && origin ? routePath(route, origin) : []),
    [route, origin?.latitude, origin?.longitude]
  );

  if (!origin) {
    return <Text style={styles.note}>{problem ?? "Finding your location..."}</Text>;
  }

  return (
    <View>
      <MapView
        // A new key recenters the map when a different route is shown.
        key={route?.id ?? "here"}
        style={styles.map}
        initialRegion={{ ...origin, latitudeDelta: 0.0015, longitudeDelta: 0.0015 }}
        showsUserLocation
        accessibilityLabel={route ? `Map of route ${route.name}` : "Map of your location"}
      >
        {route && path.length > 1 ? (
          <>
            <Polyline coordinates={path} strokeColor="#1B4FE0" strokeWidth={5} />
            <Marker coordinate={path[0]} title="Start" pinColor="green" />
            <Marker coordinate={path[path.length - 1]} title="End" />
            {progress ? (
              <Marker
                coordinate={positionOnRoute(route, origin, progress.legIndex, progress.stepsInLeg)}
                title="Estimated progress"
                pinColor="blue"
              />
            ) : null}
          </>
        ) : null}
      </MapView>
      <Text style={styles.note}>
        {!route
          ? "Choose or view a saved route to draw it."
          : route.origin
            ? `${route.name}: path estimated from steps and compass. It will not line up exactly.`
            : `${route.name}: no start location was saved, so its shape is drawn from where you are now.`}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  map: { height: 280, borderRadius: 16, marginBottom: 8 },
  note: { fontSize: 14, lineHeight: 20, color: "#334155", marginBottom: 12 },
});
