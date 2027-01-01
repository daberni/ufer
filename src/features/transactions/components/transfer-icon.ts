import { createLucideIcon } from "lucide-react";

// Money moving between the user's own accounts, drawn like the route bracket of a linked transfer: a corner at the source leading down into an arrow at the target.
export const TransferIcon = createLucideIcon({
  name: "transfer",
  node: [
    ["path", {
      d: "M15 3H7v11a4 4 0 0 0 4 4h9",
      key: "bracket"
    }],
    ["path", {
      d: "m16 14 4 4-4 4",
      key: "arrow"
    }]
  ]
});
