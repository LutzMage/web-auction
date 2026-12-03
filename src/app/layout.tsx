import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Web Auction",
  description: "A live auction game for learning real-time web development with Next.js.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
