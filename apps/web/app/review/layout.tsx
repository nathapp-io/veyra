import type { ReactNode } from "react";
import { Rail } from "../rail";
export const metadata = { title: "Review · Veyra" };
export default function ReviewLayout({ children }: { children: ReactNode }) {
  return (
    <div className="studio">
      <Rail current="review" />
      <div className="beside-rail">{children}</div>
    </div>
  );
}
