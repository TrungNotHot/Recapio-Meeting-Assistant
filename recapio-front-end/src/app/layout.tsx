import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Recapio",
  description: "Discord meeting transcripts & notes",
};

const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("recapio-theme");if(t==="dark"||(!t&&window.matchMedia("(prefers-color-scheme: dark)").matches)){document.documentElement.classList.add("dark");}}catch(e){}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
