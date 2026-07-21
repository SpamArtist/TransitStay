import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';

test('builds a least-privilege Chrome extension package', async () => {
  const outputDirectory = path.resolve('.output/chrome-mv3');
  const manifest = JSON.parse(
    await readFile(path.join(outputDirectory, 'manifest.json'), 'utf8'),
  );

  expect(manifest.manifest_version).toBe(3);
  expect(manifest.background?.service_worker).toBeTruthy();
  expect(manifest.content_scripts).toBeUndefined();
  expect(manifest.host_permissions).toBeUndefined();
  expect(manifest.optional_host_permissions).toEqual([
    'http://127.0.0.1:47831/*',
    'https://static.transitstay.test/*',
    'https://www.immobilienscout24.de/*',
  ]);
  expect(manifest.permissions).toEqual(['scripting']);
});
