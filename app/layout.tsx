import type { Metadata, Viewport } from 'next';
import { Inter } from 'next/font/google';
import './globals.css';

// Apple-Geräte zeigen ihre Systemschrift San Francisco. Inter vertritt sie überall sonst
// und wird beim Build selbst gehostet, weil die CSP nur Schriften dieser Adresse erlaubt.
const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap', preload: false });

export const metadata: Metadata = {
  title: 'Sakinly Budget',
  description: 'Euer gemeinsames Budget: Einnahmen, Ausgaben, Rechnungen und Sparziele übersichtlich an einem Ort.',
  applicationName: 'Sakinly Budget',
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    title: 'Sakinly Budget',
    statusBarStyle: 'default'
  },
  robots: { index: false, follow: false }
};
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [{ media: '(prefers-color-scheme: light)', color: '#f2f2f7' }, { media: '(prefers-color-scheme: dark)', color: '#000000' }]
};
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="de" className={inter.variable}><body>{children}</body></html>;
}
