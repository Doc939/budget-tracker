import { ImageResponse } from 'next/og';
import { PwaIconArtwork } from '../components/PwaIconArtwork';

export function generateImageMetadata() {
  return [
    { id: '192', size: { width: 192, height: 192 }, contentType: 'image/png', alt: 'Sakinly Budget App-Symbol' },
    { id: '512', size: { width: 512, height: 512 }, contentType: 'image/png', alt: 'Sakinly Budget App-Symbol' },
    { id: 'maskable', size: { width: 512, height: 512 }, contentType: 'image/png', alt: 'Sakinly Budget App-Symbol' }
  ];
}

export default async function Icon({ id }: { id: Promise<string> }) {
  const key = await id, dimension = Number(key) || 512;
  return new ImageResponse(<PwaIconArtwork rounded={key !== 'maskable'} />, { width: dimension, height: dimension });
}
