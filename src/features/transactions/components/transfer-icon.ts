import { createLucideIcon } from "lucide-react";

// Money moving between the user's own accounts, from the upper to the lower of two names: a short start at the top, a line down and a full-size lucide arrowhead, so the direction stays clear at the size of the other type icons.
export const TransferIcon = createLucideIcon({
  name: "transfer",
  node: [
    ["path", {
      d: "M13 3H8a4 4 0 0 0-4 4v5a4 4 0 0 0 4 4h12",
      key: "line"
    }],
    ["path", {
      d: "m15 11 5 5-5 5",
      key: "arrow"
    }]
  ]
});
