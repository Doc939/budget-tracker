import { ImageResponse } from 'next/og';
import { PwaIconArtwork } from '../components/PwaIconArtwork';

export const size = { width: 180, height: 180 };
export const contentType = 'image/png';

export default function AppleIcon() {
  return new ImageResponse(<PwaIconArtwork />, size);
}