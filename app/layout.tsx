import type { Metadata, Viewport } from 'next';
import { PwaRegister } from '../components/pwa-register';
import './globals.css';

export const metadata: Metadata = {
  title: 'FrameX Grocery App',
  description: 'Fast grocery point of sale',
  manifest: '/manifest.webmanifest',
  icons: {
    icon: [{ url: '/framex-logo.png', type: 'image/png' }],
    shortcut: '/framex-logo.png',
    apple: '/framex-logo.png',
  },
};

export const viewport: Viewport = {
  themeColor: '#08a83f',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <PwaRegister />
        {children}
      </body>
    </html>
  );
}
