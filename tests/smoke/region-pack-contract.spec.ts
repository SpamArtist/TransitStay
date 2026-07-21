import { expect, test } from '@playwright/test';
import { parseTransitCatalogue, RegionPackError } from '../../src/region-pack';

const packId = 'contract-pack';

test('maps catalogue records into all canonical Transit Modes', () => {
  const catalogue = parseTransitCatalogue(
    JSON.stringify({
      schemaVersion: 1,
      packId,
      lines: [
        line('bus-national', 'scheduled-bus'),
        line('tram-national', 'tram'),
        line('ubahn-national', 'u-bahn'),
        line('sbahn-national', 's-bahn'),
        line('regional-national', 'regional-rail'),
        line('intercity-national', 'long-distance-intercity-rail'),
      ],
    }),
    packId,
  );

  expect(catalogue.lines.map((line) => line.mode)).toEqual([
    'scheduled-bus',
    'tram',
    'u-bahn',
    's-bahn',
    'regional-rail',
    'long-distance-intercity-rail',
  ]);
});

test('rejects invalid or unmapped Transit Modes', () => {
  expectCatalogueError({
    schemaVersion: 1,
    packId,
    lines: [line('waterbus-national', 'waterbus')],
  });
});

test('keeps Transit Line Identity independent of label, source, city, and geometry fragment', () => {
  const catalogue = parseTransitCatalogue(
    JSON.stringify({
      schemaVersion: 1,
      packId,
      lines: [
        {
          ...line('national-ic-90', 'long-distance-intercity-rail'),
          label: 'ICE 90',
          sourceIds: ['city-feed-ic-90', 'region-feed-ice-90'],
          regionalFragments: [
            {
              id: 'ic-90-city-fragment',
              sourceId: 'city-feed-ic-90',
              regionId: 'munich-city',
              geometryId: 'geom-a',
            },
            {
              id: 'ic-90-region-fragment',
              sourceId: 'region-feed-ice-90',
              regionId: 'bavaria-region',
              geometryId: 'geom-b',
            },
          ],
        },
      ],
    }),
    packId,
  );

  expect(catalogue.lines[0]).toMatchObject({
    id: 'national-ic-90',
    nationalIdentity: 'national-ic-90',
    sourceIds: ['city-feed-ic-90', 'region-feed-ice-90'],
  });
  expect(catalogue.lines[0]?.regionalFragments).toHaveLength(2);
});

test('qualifies duplicate public labels and rejects unresolved label collisions', () => {
  const qualified = parseTransitCatalogue(
    JSON.stringify({
      schemaVersion: 1,
      packId,
      lines: [
        {
          ...line('north-u2', 'u-bahn'),
          label: 'U2',
          operator: 'Metro North',
          network: 'Metro',
          corridor: 'Central - Harbor',
        },
        {
          ...line('south-u2', 'u-bahn'),
          label: 'U2',
          operator: 'Metro South',
          network: 'Metro',
          corridor: 'Airport - Hillside',
        },
      ],
    }),
    packId,
  );
  expect(qualified.lines.map((line) => line.operator)).toEqual([
    'Metro North',
    'Metro South',
  ]);

  expectCatalogueError({
    schemaVersion: 1,
    packId,
    lines: [
      {
        ...line('north-u2', 'u-bahn'),
        label: 'U2',
        operator: 'Metro',
        network: 'Metro',
        corridor: 'Central - Harbor',
      },
      {
        ...line('duplicate-u2', 'u-bahn'),
        label: 'U2',
        operator: 'Metro',
        network: 'Metro',
        corridor: 'Central - Harbor',
      },
    ],
  });
});

test('rejects national identity and region fragment collisions', () => {
  expectCatalogueError({
    schemaVersion: 1,
    packId,
    lines: [
      line('identity-collision', 'tram'),
      {
        ...line('identity-collision', 'tram'),
        label: 'Tram 99',
        corridor: 'East - West',
      },
    ],
  });

  expectCatalogueError({
    schemaVersion: 1,
    packId,
    lines: [
      line('first-fragment', 'scheduled-bus', 'shared-fragment'),
      line('second-fragment', 'scheduled-bus', 'shared-fragment'),
    ],
  });
});

function line(id: string, mode: string, fragmentId = `${id}-fragment`) {
  return {
    id,
    nationalIdentity: id,
    operator: `${id} Operator`,
    network: `${id} Network`,
    sourceIds: [`${id}-source`],
    regionalFragments: [
      {
        id: fragmentId,
        sourceId: `${id}-source`,
        regionId: `${id}-region`,
        geometryId: `${id}-geometry`,
      },
    ],
    mode,
    label: id,
    corridor: `${id} Corridor`,
    color: '#123456',
  };
}

function expectCatalogueError(catalogue: unknown): void {
  try {
    parseTransitCatalogue(JSON.stringify(catalogue), packId);
    throw new Error('expected catalogue error');
  } catch (error) {
    expect(error).toBeInstanceOf(RegionPackError);
    expect((error as RegionPackError).code).toBe('catalogue-schema');
  }
}
