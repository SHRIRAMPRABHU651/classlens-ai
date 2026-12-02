import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "ClassLens AI | Recording review", description: "Evidence-led online-class quality assessment" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
