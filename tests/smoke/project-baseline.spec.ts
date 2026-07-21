import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test('documents a portable manual build, installation, and removal workflow', async () => {
  const readme = await readFile('README.md', 'utf8');

  expect(readme).toContain('npm run build');
  expect(readme).toContain('.output/chrome-mv3');
  expect(readme).toContain('Load unpacked');
  expect(readme).toContain('Disable on fictional fixture');
  expect(readme).toContain('Remove');
  expect(readme).not.toMatch(/\b(macOS|Windows|Linux)-only\b/i);
});

test('publishes the required open-source governance baseline', async () => {
  const [license, contributionGuide, codeOfConduct, packageJson] =
    await Promise.all([
      readFile('LICENSE', 'utf8'),
      readFile('CONTRIBUTING.md', 'utf8'),
      readFile('CODE_OF_CONDUCT.md', 'utf8'),
      readFile('package.json', 'utf8'),
    ]);

  expect(license).toContain('Mozilla Public License Version 2.0');
  expect(JSON.parse(packageJson).license).toBe('MPL-2.0');
  expect(contributionGuide).toContain('Developer Certificate of Origin');
  expect(contributionGuide).toContain('Signed-off-by:');
  expect(codeOfConduct).toContain('Contributor Covenant Code of Conduct');
  expect(codeOfConduct).toContain('version 2.1');
});

test('states the fictional-data and private-pipeline boundary', async () => {
  const contributionGuide = await readFile('CONTRIBUTING.md', 'utf8');

  expect(contributionGuide).toContain('wholly fictional');
  expect(contributionGuide).toContain('must stay private');
  expect(contributionGuide).toContain('production transit data');
  expect(contributionGuide).toContain('signing keys');
});

test('keeps selected-tile transit preparation off the content-script main thread', async () => {
  const [overlaySource, workerSource] = await Promise.all([
    readFile('entrypoints/transit-overlay.ts', 'utf8'),
    readFile('src/transit-preparation-worker.ts', 'utf8'),
  ]);
  const overlayImports = overlaySource.slice(0, overlaySource.indexOf('const rootId'));

  expect(overlayImports).not.toContain('selectTransitLinesFromTileBuckets');
  expect(overlayImports).not.toContain('buildTransitTileIndex');
  expect(overlaySource).not.toContain('usedWorker: false');
  expect(overlaySource).not.toContain('new Blob');
  expect(overlaySource).toContain(
    "import TransitPreparationWorker from '../src/transit-preparation-worker?worker&inline'",
  );
  expect(workerSource).toContain(
    "import { selectTransitLinesFromTileBuckets } from './transit-tile-index'",
  );
  expect(workerSource).not.toContain('function selectTransitLinesFromTileBuckets');
  expect(overlaySource).toContain(
    'dataset.transitstayPrepThread = preparedOverlay.prepThread',
  );
});
