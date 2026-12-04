import type { Metadata, Viewport } from "next";
import "./globals.css";

/** Vercel 연결 후 배포 주소로 바꾼다 (스타터 1부 3단계) */
export const SITE_URL = "https://come-on-ashen.vercel.app";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: "come-on",
  description: "모험가가 내가 설계한 연쇄 함정에 줄줄이 걸려드는 걸 지켜보는 미니 로그라이트 디펜스",
  applicationName: "come-on",
  appleWebApp: { capable: true, title: "come-on", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#0a0a0c",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}
