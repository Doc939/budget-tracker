import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'zusammen. · Budget Tracker',
    short_name: 'zusammen.',
    description: 'Euer gemeinsames Budget, direkt vom Startbildschirm erreichbar.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#f5f6f2',
    theme_color: '#1e2a4a',
    icons: [
      { src: '/icon/192', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon/512', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
    ]
  };
}
