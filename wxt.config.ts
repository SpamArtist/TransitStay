import { defineConfig } from 'wxt';

export default defineConfig({
  manifest: {
    name: 'TransitStay',
    description:
      'See a persistent Transit Overlay on supported property-map pages.',
    minimum_chrome_version: '120',
    permissions: ['scripting'],
    optional_host_permissions: [
      'http://127.0.0.1:47831/*',
      'https://static.transitstay.test/*',
      'https://www.immobilienscout24.de/*',
    ],
  },
});
