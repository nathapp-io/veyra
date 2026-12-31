import type { ReactNode } from "react";
import { Rail } from "../rail";
export const metadata = { title: "Brands · Veyra" };
export default function BrandsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="studio">
      <Rail current="brands" />
      <div className="beside-rail">{children}</div>
    </div>
  );
}
