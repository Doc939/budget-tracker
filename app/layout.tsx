import type { Metadata, Viewport } from 'next';
import { DM_Sans, Manrope } from 'next/font/google';
import './globals.css';

// Self-hosted at build time: the CSP only allows fonts from this origin.
const body = DM_Sans({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--font-body', display: 'swap' });
const head = Manrope({ subsets: ['latin'], weight: ['400', '500', '600', '700', '800'], variable: '--font-head', display: 'swap' });

export const metadata: Metadata = {
  title: 'Budget Tracker · Gemeinsam den Überblick behalten',
  description: 'Euer gemeinsames Budget: Einnahmen, Ausgaben, Rechnungen und Sparziele übersichtlich an einem Ort.',
  applicationName: 'zusammen.',
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    title: 'zusammen.',
    statusBarStyle: 'default'
  },
  robots: { index: false, follow: false }
};
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#1e2a4a'
};
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="de" className={`${body.variable} ${head.variable}`}><body>{children}</body></html>;
}
