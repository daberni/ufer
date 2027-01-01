import { createLucideIcon } from "lucide-react";

// Money moving between the user's own accounts: a dot at the source, a rounded line down and an arrow into the target. The dot and the arrow are 14 of the 24 units apart, which the transfer route relies on to place them beside its two lines.
export const TransferIcon = createLucideIcon({
  name: "transfer",
  node: [
    ["circle", {
      cx: "18",
      cy: "5",
      r: "1.5",
      fill: "currentColor",
      key: "source"
    }],
    ["path", {
      d: "M18 5h-7a6 6 0 0 0-6 6v2a6 6 0 0 0 6 6h9",
      key: "line"
    }],
    ["path", {
      d: "m16.5 15.5 3.5 3.5-3.5 3.5",
      key: "arrow"
    }]
  ]
});
