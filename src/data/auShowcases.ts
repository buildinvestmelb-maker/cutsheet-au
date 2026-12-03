import type { AustralianStateCode, SitePolygon } from '../types/terrain';

export interface AuShowcaseSite {
  id: string;
  label: string;
  suburb: string;
  state: AustralianStateCode;
  demBadge: string;
  demTone: 'emerald' | 'sky';
  tagline: string;
  polygon: SitePolygon;
}

/**
 * Curated iconic Australian showcase sites enabling 1-click live topography, hydrology,
 * and 3D Studio exploration within seconds of opening CutSheet AU.
 */
export const AU_SHOWCASE_SITES: AuShowcaseSite[] = [
  {
    id: 'brisbane-lidar',
    label: 'Brisbane Foothills',
    suburb: 'Bardon / Paddington, QLD',
    state: 'QLD',
    demBadge: 'Sub-Metre QLD AHD LiDAR',
    demTone: 'emerald',
    tagline: 'Bare-earth hillside & gully',
    polygon: {
      name: 'Brisbane Foothills Showcase (QLD LiDAR)',
      ring: [
        [152.9878, -27.4584],
        [152.9896, -27.4584],
        [152.9896, -27.4601],
        [152.9878, -27.4601],
      ],
    },
  },
  {
    id: 'sydney-ridge',
    label: 'Northern Beaches Ridge',
    suburb: 'Beacon Hill, NSW',
    state: 'NSW',
    demBadge: '5m NSW AHD LiDAR',
    demTone: 'emerald',
    tagline: 'Coastal ridge & solar aspect',
    polygon: {
      name: 'Northern Beaches Ridge Showcase (NSW LiDAR)',
      ring: [
        [151.2558, -33.7518],
        [151.2584, -33.7518],
        [151.2584, -33.7540],
        [151.2558, -33.7540],
      ],
    },
  },
  {
    id: 'melbourne-valley',
    label: 'Yarra Valley Hillside',
    suburb: 'Kew / Studley Park, VIC',
    state: 'VIC',
    demBadge: '15m GEM-15 · MGA2020',
    demTone: 'sky',
    tagline: '20m+ relief & ponding basins',
    polygon: {
      name: 'Yarra Valley Hillside Showcase (VIC)',
      ring: [
        [145.0315, -37.8078],
        [145.0358, -37.8078],
        [145.0358, -37.8110],
        [145.0315, -37.8110],
      ],
    },
  },
];
