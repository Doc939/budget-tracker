import { ImageResponse } from 'next/og';
import { PwaIconArtwork } from '../components/PwaIconArtwork';

export function generateImageMetadata() {
  return [
    { id: '192', size: { width: 192, height: 192 }, contentType: 'image/png', alt: 'zusammen. App-Symbol' },
    { id: '512', size: { width: 512, height: 512 }, contentType: 'image/png', alt: 'zusammen. App-Symbol' }
  ];
}

export default async function Icon({ id }: { id: Promise<string> }) {
  const dimension = Number(await id);
  return new ImageResponse(<PwaIconArtwork />, { width: dimension, height: dimension });
}