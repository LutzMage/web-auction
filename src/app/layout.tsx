import type { Metadata } from "next";
import { Fredoka, Inter } from "next/font/google";
import "./globals.css";

// Fredoka for headings, numbers and buttons, Inter for everything else (docs/design-guidelines.md).
const fredoka = Fredoka({ subsets: ["latin"], display: "swap", variable: "--font-fredoka" });
const inter = Inter({ subsets: ["latin"], display: "swap", variable: "--font-inter" });

export const metadata: Metadata = {
  title: "Web Auction",
  description: "A live auction game for learning real-time web development with Next.js.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${fredoka.variable} ${inter.variable}`}>
      <body>{children}</body>
    </html>
  );
}
