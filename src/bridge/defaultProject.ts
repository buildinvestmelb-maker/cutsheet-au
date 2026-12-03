import { getMga2020FromLng, type SiteProject } from './types';

const DEFAULT_LAT = -33.9249;
const DEFAULT_LNG = 150.7932;
const { mgaZone, mgaEpsg } = getMga2020FromLng(DEFAULT_LNG);

/**
 * Default standalone SiteProject reference used by useOsBridge when running outside
 * the Lab Computer desktop iframe.
 */
export const DEFAULT_PROJECT: SiteProject = {
  projectId: 'deal-nsw-western-sydney',
  name: 'Western Sydney Precinct 14',
  updatedAt: '2026-11-23T06:00:00.000Z',
  location: {
    address: '142 Fifteenth Avenue, Austral NSW 2179',
    lga: 'Liverpool City Council',
    state: 'NSW',
    lat: DEFAULT_LAT,
    lng: DEFAULT_LNG,
    mgaZone,
    mgaEpsg,
  },
  geometry: {
    parcelId: 'Lot 14 DP 1248902',
    parcelIdScheme: 'lot-dp',
    grossAreaSqm: 48200,
    netDevelopableAreaSqm: 34650,
  },
};
