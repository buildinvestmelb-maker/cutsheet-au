import type { AustralianStateCode } from '../types/terrain';

export interface AuCapitalPreset {
  id: string;
  label: string;
  shortLabel: string;
  state: AustralianStateCode;
  center: [number, number]; // [lng, lat]
  zoom: number;
}

/** National Australia viewport default: lat -26.5, lng 134.5, zoom 4.2 */
export const DEFAULT_AU_CENTER: [number, number] = [134.5, -26.5];
export const DEFAULT_AU_ZOOM = 4.2;

/** One-click capital city viewport quick-jumps (pure navigation — no hardcoded site polygons) */
export const AU_CAPITAL_PRESETS: AuCapitalPreset[] = [
  {
    id: 'sydney',
    label: 'Sydney',
    shortLabel: 'SYD',
    state: 'NSW',
    center: [151.2093, -33.8688],
    zoom: 11.2,
  },
  {
    id: 'melbourne',
    label: 'Melbourne',
    shortLabel: 'MEL',
    state: 'VIC',
    center: [144.9631, -37.8136],
    zoom: 11.2,
  },
  {
    id: 'brisbane',
    label: 'Brisbane',
    shortLabel: 'BNE',
    state: 'QLD',
    center: [153.0251, -27.4698],
    zoom: 11.2,
  },
  {
    id: 'perth',
    label: 'Perth',
    shortLabel: 'PER',
    state: 'WA',
    center: [115.8605, -31.9505],
    zoom: 11.2,
  },
  {
    id: 'adelaide',
    label: 'Adelaide',
    shortLabel: 'ADL',
    state: 'SA',
    center: [138.6007, -34.9285],
    zoom: 11.2,
  },
];
