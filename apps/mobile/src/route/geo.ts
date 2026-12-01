/**
 * Turns a recorded route into map coordinates. Pure logic with no Expo imports.
 *
 * A route is only step counts and compass headings, so the path is an estimate:
 * it assumes an average stride, uses magnetic headings, and drifts with every
 * leg. It is for showing the shape of a walk, not for locating anyone.
 */
import type { Route } from "./types";

export const STRIDE_METERS = 0.7;
const METERS_PER_DEGREE = 111_320;

export type Coordinate = { latitude: number; longitude: number };

export function moveBy(from: Coordinate, meters: number, headingDeg: number): Coordinate {
  const heading = (headingDeg * Math.PI) / 180;
  const latitude = from.latitude + (meters * Math.cos(heading)) / METERS_PER_DEGREE;
  const shrink = Math.cos((from.latitude * Math.PI) / 180);
  const longitude =
    from.longitude +
    (meters * Math.sin(heading)) / (METERS_PER_DEGREE * Math.max(shrink, 0.01));
  return { latitude, longitude };
}

/** The start point followed by the end of each leg. */
export function routePath(route: Route, origin: Coordinate): Coordinate[] {
  const path = [origin];
  for (const leg of route.legs) {
    path.push(moveBy(path[path.length - 1], leg.steps * STRIDE_METERS, leg.headingDeg));
  }
  return path;
}

/** Where guidance thinks the user is along the drawn path. */
export function positionOnRoute(
  route: Route,
  origin: Coordinate,
  legIndex: number,
  stepsInLeg: number
): Coordinate {
  const leg = route.legs[legIndex];
  const legStart = routePath(route, origin)[legIndex];
  return moveBy(legStart, Math.min(stepsInLeg, leg.steps) * STRIDE_METERS, leg.headingDeg);
}
