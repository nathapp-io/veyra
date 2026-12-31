import type { ReactNode } from "react";
import { Rail } from "../rail";
export const metadata = { title: "Social studio · Veyra" };
export default function SocialLayout({ children }: { children: ReactNode }) {
  return (
    <div className="studio">
      <Rail current="social" />
      <div className="beside-rail">{children}</div>
    </div>
  );
}
