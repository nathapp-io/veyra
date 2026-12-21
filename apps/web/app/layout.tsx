import "./studio.css";
import type { ReactNode } from "react";
export const metadata = {
  title: "Veyra · Topic studio",
  description: "Plan posts and videos in one private workspace.",
};
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
